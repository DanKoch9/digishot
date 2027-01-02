import type { ServerEnv } from '../env.ts';
import { requireAdminSession } from '../lib/admin-session.ts';
import { discountCents, getShopSettings, getShopStock, json, normalizeDiscountCode, orderNumber, readJson, validateSettings, VARIANTS, type ShopOrder, type ShopStock } from '../lib/shop.ts';
import { processOrderNotifications } from '../lib/order-notifications.ts';
import { buildPacketaCsv, readPacketaShipment, type PacketaOrder } from '../lib/packeta.ts';
import { invoicePdf, buildInvoicesCsv, invoiceFilename, type InvoiceOrder } from '../lib/invoice.ts';
import { cancelStripeOrder, refundStripeOrder } from './stripe.ts';

type AdminOrder = Pick<ShopOrder, 'id' | 'variant' | 'status' | 'name' | 'email' | 'phone' | 'street' | 'city'
    | 'postal_code' | 'country' | 'note' | 'packeta_point_id' | 'packeta_point_name' | 'packeta_packet_id' | 'packeta_barcode'
    | 'packeta_status' | 'packeta_error' | 'packeta_exported_at' | 'price_cents' | 'shipping_cents'
    | 'discount_code' | 'discount_cents' | 'variable_symbol' | 'due_date' | 'created_at' | 'payment_method'
    | 'invoice_number' | 'invoice_issued_at' | 'credit_note_number' | 'credit_note_issued_at'
    | 'sale_date' | 'delivery_date' | 'proof_issued_at'>
    & { has_stripe_session: number; stripe_refunded_cents: number; stripe_refund_status: string | null; stripe_disputed: number;
        can_issue_invoice: number; notification_status: string; notification_error: string | null };

const INVOICE_ORDER_COLUMNS = `id, variant, name, email, phone, street, city, postal_code, country,
    price_cents, shipping_cents, variable_symbol, payment_method, environment, language,
    packeta_point_id, packeta_point_name, invoice_number, invoice_issued_at,
    credit_note_number, credit_note_issued_at, sale_date, delivery_date, proof_issued_at`;

const transitions: Record<string, string[]> = {
    awaiting_payment: ['paid', 'cancelled'],
    claimed_payment: ['paid', 'cancelled'],
    paid: ['cancelled'],
    cancelled: [],
};

const CAN_SHIP = `(status = 'paid' OR (payment_method = 'cod' AND status = 'awaiting_payment'))
    AND credit_note_number IS NULL AND stripe_refund_requested_at IS NULL
    AND stripe_refunded_cents = 0 AND stripe_disputed = 0`;
const CAN_ISSUE_INVOICE = `(o.status = 'paid' OR (o.payment_method = 'cod' AND o.status = 'awaiting_payment' AND o.packeta_exported_at IS NOT NULL))
    AND o.invoice_number IS NULL AND o.credit_note_number IS NULL
    AND o.stripe_refunded_cents = 0 AND o.stripe_disputed = 0
    AND (o.stripe_refund_status IS NULL OR o.stripe_refund_status = 'failed')
    AND NOT EXISTS (SELECT 1 FROM shop_customer_notifications
        WHERE order_id = o.id AND step = 'paid' AND status IN ('pending', 'sending'))`;
const PREVIOUS_PACKET = `packeta_packet_id IS NOT NULL OR packeta_barcode IS NOT NULL
    OR coalesce(packeta_status IN ('creating', 'created', 'uncertain'), 0)`;

export async function handleShopAdmin(request: Request, env: ServerEnv, ctx?: ExecutionContext): Promise<Response> {
    const denied = await requireAdminSession(request, env);
    if (denied) return denied;
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    try {
        if (path === '/api/admin/shop/process-emails' && request.method === 'POST') {
            return json({ success: true, emails: await processOrderNotifications(env) });
        }
        if (path === '/api/admin/shop/codes' && request.method === 'GET') {
            const { results } = await env.DB.prepare(`SELECT code, kind, value, enabled FROM shop_discount_codes
                WHERE environment = ? ORDER BY rowid DESC`).bind(env.ENVIRONMENT).all();
            return json({ codes: results });
        }
        if (path === '/api/admin/shop/codes' && ['POST', 'PUT', 'DELETE'].includes(request.method)) {
            const body = await readJson(request);
            const code = normalizeDiscountCode(body.code);
            if (!code) return json({ error: 'Use 1–32 letters (A–Z), digits, hyphens or underscores.' }, 400);
            if (request.method === 'DELETE') {
                const deleted = await env.DB.prepare(`DELETE FROM shop_discount_codes
                    WHERE environment = ? AND code = ? RETURNING code`).bind(env.ENVIRONMENT, code).first();
                return deleted ? json({ code }) : json({ error: 'Code not found.' }, 404);
            }
            if (request.method === 'PUT') {
                if (typeof body.enabled !== 'boolean') return json({ error: 'Invalid code status.' }, 400);
                const updated = await env.DB.prepare(`UPDATE shop_discount_codes SET enabled = ?
                    WHERE environment = ? AND code = ? RETURNING code`)
                    .bind(Number(body.enabled), env.ENVIRONMENT, code).first();
                return updated ? json({ code }) : json({ error: 'Code not found.' }, 404);
            }
            const { kind, value } = body;
            if ((kind !== 'fixed' && kind !== 'percent') || typeof value !== 'number' || !Number.isSafeInteger(value)
                || value < 1 || value > (kind === 'percent' ? 100 : 999999)) {
                return json({ error: 'Enter a positive whole CZK amount or a percentage from 1 to 100.' }, 400);
            }
            if (!discountCents({ code, kind, value }, await getShopSettings(env), env)) {
                return json({ error: 'This discount cannot be applied at the current camera price and shipping rate.' }, 400);
            }
            const created = await env.DB.prepare(`INSERT INTO shop_discount_codes (environment, code, kind, value)
                VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING code`)
                .bind(env.ENVIRONMENT, code, kind, value).first();
            return created ? json({ code }, 201) : json({ error: 'This code already exists.' }, 409);
        }
        if (path === '/api/admin/shop/stock' && request.method === 'GET') {
            return json({ stock: await getShopStock(env) });
        }
        if (path === '/api/admin/shop/stock/history' && request.method === 'GET') {
            const before = Number(new URL(request.url).searchParams.get('before'));
            const { results } = await env.DB.prepare(`SELECT id, variant, reason, quantity_before, quantity_after, order_id, created_at
                FROM shop_stock_history WHERE id < ? ORDER BY id DESC LIMIT 51`)
                .bind(Number.isSafeInteger(before) && before > 0 ? before : Number.MAX_SAFE_INTEGER)
                .all<{ id: number; order_id: number | null }>();
            const history = results.slice(0, 50).map(({ order_id, ...entry }) => ({
                ...entry, order_number: order_id === null ? null : orderNumber({ id: order_id }),
            }));
            return json({ history, next_before: results.length > 50 ? history[49].id : null });
        }
        const setStock = path === '/api/admin/shop/stock/set';
        if ((setStock || path === '/api/admin/shop/stock/restock') && request.method === 'POST') {
            const { variant, quantity, version, expected_quantity } = await readJson(request);
            if (typeof variant !== 'string' || !VARIANTS.includes(variant)
                || typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < (setStock ? 0 : 1)
                || (setStock && !Number.isSafeInteger(expected_quantity))
                || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
                return json({ error: setStock ? 'Enter a whole number of zero or more.' : 'Enter a positive whole number.' }, 400);
            }
            // Restock adds to the live count. An absolute correction must also match the count the admin saw.
            const item = await env.DB.prepare(`INSERT INTO shop_stock_history (variant, reason, quantity_before, quantity_after)
                SELECT variant, ?, quantity, ${setStock ? '?' : 'quantity + ?'} FROM shop_stock
                WHERE variant = ? AND version = ? AND quantity ${setStock ? '=' : '<='} ?
                RETURNING variant, quantity_after AS quantity, ? AS version`)
                .bind(setStock ? 'set' : 'restock', quantity, variant, version,
                    setStock ? expected_quantity : Number.MAX_SAFE_INTEGER - quantity, version + 1).first<ShopStock>();
            return item ? json({ item }) : json({ error: 'Stock changed or the total is too large. Refresh before trying again.' }, 409);
        }
        if (path === '/api/admin/shop/settings' && request.method === 'GET') {
            return json({ settings: await getShopSettings(env), environment: env.ENVIRONMENT,
                sending_available: !!env.EMAIL && env.ORDER_SENDING_ENABLED === 'true' });
        }
        if (path === '/api/admin/shop/settings' && request.method === 'PUT') {
            const settings = validateSettings(await readJson(request));
            if (!settings) return json({ error: 'Check the Czech IBAN, recipient, prices, symbols and payment deadline. A VS prefix must be 1–3 digits without a leading zero.' }, 400);
            const updated = await env.DB.prepare(`UPDATE shop_settings SET version = version + 1, enabled = ?, price_cents = ?,
                shipping_cents = ?, iban = ?, recipient = ?, message_template = ?, due_days = ?, vs_prefix = ?,
                constant_symbol = ?, specific_symbol = ? WHERE id = 1 AND version = ? RETURNING version`)
                .bind(settings.enabled, settings.price_cents, settings.shipping_cents, settings.iban, settings.recipient,
                    settings.message_template, settings.due_days, settings.vs_prefix, settings.constant_symbol,
                    settings.specific_symbol, settings.version).first();
            return updated ? json({ settings: await getShopSettings(env) }) : json({ error: 'Settings changed elsewhere. Refresh before saving.' }, 409);
        }
        if (path === '/api/admin/shop/orders' && request.method === 'GET') {
            const url = new URL(request.url);
            const before = Number(url.searchParams.get('before'));
            const status = url.searchParams.get('status');
            if (status !== null && status !== 'exported' && !Object.hasOwn(transitions, status)) return json({ error: 'Invalid order status' }, 400);
            // Keep receipt credentials, request IDs and unrelated future columns out of the dashboard response.
            const orders = await env.DB.prepare(`SELECT o.id, o.variant, o.status, o.name, o.email, o.phone,
                o.street, o.city, o.postal_code, o.country, o.note, o.packeta_point_id, o.packeta_point_name,
                o.packeta_packet_id, o.packeta_barcode, o.packeta_status, o.packeta_error, o.packeta_exported_at, o.price_cents, o.shipping_cents,
                o.discount_code, o.discount_cents, o.variable_symbol, o.due_date, o.created_at, o.payment_method, o.stripe_session_id IS NOT NULL AS has_stripe_session,
                o.stripe_refunded_cents, o.stripe_refund_status, o.stripe_disputed,
                o.invoice_number, o.invoice_issued_at, o.credit_note_number, o.credit_note_issued_at,
                o.sale_date, o.delivery_date, o.proof_issued_at,
                (${CAN_ISSUE_INVOICE}) AS can_issue_invoice, n.status AS notification_status, n.error_code AS notification_error
                FROM shop_orders o JOIN shop_order_notifications n ON n.order_id = o.id
                WHERE o.environment = ? AND o.id < ?
                  AND CASE WHEN o.packeta_exported_at IS NOT NULL AND o.status != 'cancelled' THEN 'exported' ELSE o.status END
                      ${status === null ? '!=' : '='} ?
                ORDER BY o.id DESC LIMIT 50`)
                .bind(env.ENVIRONMENT, before > 0 && Number.isSafeInteger(before) ? before : 10000000, status ?? 'cancelled').all<AdminOrder>();
            const notifications = orders.results.length ? await env.DB.prepare(`SELECT order_id, step, status, error_code
                FROM shop_customer_notifications WHERE order_id IN (${orders.results.map(() => '?').join(',')}) ORDER BY id`)
                .bind(...orders.results.map(order => order.id)).all<{ order_id: number; step: string; status: string; error_code: string | null }>() : { results: [] };
            return json({ orders: orders.results.map(order => ({
                ...order, payment: { number: orderNumber(order), total_cents: order.price_cents + order.shipping_cents },
                customer_emails: notifications.results.filter(job => job.order_id === order.id),
            })), next_before: orders.results.length === 50 ? orders.results.at(-1)!.id : null });
        }
        if (path === '/api/admin/shop/shipping' && request.method === 'GET') {
            const params = new URL(request.url).searchParams;
            const status = params.get('status');
            const exported = params.get('exported');
            const tracked = params.get('tracked');
            const before = Number(params.get('before'));
            if ((status && !Object.hasOwn(transitions, status)) || ![null, '0', '1'].includes(exported)
                || ![null, '0', '1'].includes(tracked)) return json({ error: 'Invalid shipping filter.' }, 400);
            const rows = await env.DB.prepare(`SELECT id, name, variant, status, payment_method, created_at, packeta_point_id,
                    packeta_point_name, packeta_exported_at, packeta_barcode, (${CAN_SHIP}) AS can_ship,
                    (${PREVIOUS_PACKET}) AS previous_packet
                FROM shop_orders WHERE environment = ? AND id < ? AND status = coalesce(?, status)
                    AND (? IS NULL OR (packeta_exported_at IS NOT NULL) = ?)
                    AND (? IS NULL OR (packeta_barcode IS NOT NULL) = ?)
                ORDER BY id DESC LIMIT 50`)
                .bind(env.ENVIRONMENT, before > 0 && Number.isSafeInteger(before) ? before : Number.MAX_SAFE_INTEGER,
                    status || null, exported, Number(exported), tracked, Number(tracked))
                .all<Pick<ShopOrder, 'id' | 'name' | 'variant' | 'status' | 'payment_method' | 'created_at' | 'packeta_point_id'
                    | 'packeta_point_name' | 'packeta_exported_at' | 'packeta_barcode'> & { can_ship: number; previous_packet: number }>();
            return json({ orders: rows.results.map(order => ({ ...order, number: orderNumber(order) })),
                next_before: rows.results.length === 50 ? rows.results.at(-1)!.id : null, environment: env.ENVIRONMENT });
        }
        if (path === '/api/admin/shop/shipping/sync' && request.method === 'POST') {
            const { shipment } = await readJson(request);
            if (typeof shipment !== 'string' || !/^[DB][A-Z0-9*-]{2,63}$/.test(shipment)) {
                return json({ error: 'Enter the D-code or B-code from the Packeta delivery note.' }, 400);
            }
            const password = env.PACKETA_API_PASSWORD?.trim();
            if (env.ENVIRONMENT === 'preview' || !password) return json({ error: 'Packeta tracking sync is unavailable in this environment.' }, 503);
            let result;
            try {
                result = await readPacketaShipment(password, shipment);
            } catch {
                return json({ error: 'Could not read the delivery note. Check the code and Packeta credentials, then retry.' }, 502);
            }
            const updated = await env.DB.prepare(`WITH parcels AS (
                    SELECT json_extract(value, '$[0]') AS order_id, json_extract(value, '$[1]') AS packet_id FROM json_each(?)
                ) UPDATE shop_orders SET packeta_packet_id = parcels.packet_id, packeta_barcode = 'Z' || parcels.packet_id,
                    packeta_status = 'created', packeta_error = NULL, updated_at = CURRENT_TIMESTAMP
                FROM parcels WHERE shop_orders.id = parcels.order_id AND environment = ? AND packeta_point_id != ''
                    AND packeta_packet_id IS NULL AND packeta_barcode IS NULL
                    AND NOT EXISTS (SELECT 1 FROM shop_orders existing WHERE existing.packeta_packet_id = parcels.packet_id)
                RETURNING id`).bind(JSON.stringify(result.matches), env.ENVIRONMENT).all<{ id: number }>();
            return json({ imported: updated.results.length, skipped: result.total - updated.results.length });
        }
        if (path === '/api/admin/shop/shipping/export' && request.method === 'POST') {
            const { ids, confirm } = await readJson(request);
            if (!Array.isArray(ids) || !ids.length || ids.some(id => !Number.isSafeInteger(id) || id < 1)
                || new Set(ids).size !== ids.length) return json({ error: 'Select valid orders.' }, 400);
            // Recheck the entire selection in the write so a stale row cannot cause a partial batch.
            let eligible = "packeta_point_id != ''";
            if (confirm !== 'EXPORT_RISKY') {
                eligible += ` AND ${CAN_SHIP} AND packeta_exported_at IS NULL AND NOT (${PREVIOUS_PACKET})`;
            }
            const selection = `WITH selected AS MATERIALIZED (
                SELECT id FROM shop_orders WHERE environment = ? AND id IN (SELECT value FROM json_each(?)) AND ${eligible}
            )`;
            const guard = 'WHERE id IN (SELECT id FROM selected) AND (SELECT count(*) FROM selected) = ?';
            const params = [env.ENVIRONMENT, JSON.stringify(ids), ids.length];
            const rows = await env.DB.prepare(`${selection} UPDATE shop_orders
                SET packeta_exported_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP ${guard}
                RETURNING id, name, email, phone, country, packeta_point_id, price_cents, shipping_cents, payment_method`)
                .bind(...params).all<PacketaOrder>();
            if (!rows.results.length) return json({ error: 'Orders cannot be exported. Refresh and check the selection.' }, 409);
            const csv = buildPacketaCsv(rows.results.sort((a, b) => a.id - b.id), env.PACKETA_ESHOP);
            return new Response(csv, { headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': 'attachment; filename="digishot-packeta.csv"',
                'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
                'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
            } });
        }
        if (path === '/api/admin/shop/invoices/export' && request.method === 'GET') {
            const url = new URL(request.url);
            const month = url.searchParams.get('month');
            const year = url.searchParams.get('year');
            if (month !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: 'Invalid month (use YYYY-MM)' }, 400);
            if (year !== null && !/^\d{4}$/.test(year)) return json({ error: 'Invalid year (use YYYY)' }, 400);
            const period = month ?? year ?? undefined;
            const rows = period
                ? await env.DB.prepare(`SELECT ${INVOICE_ORDER_COLUMNS} FROM shop_orders
                    WHERE environment = ? AND invoice_number IS NOT NULL
                      AND (substr(invoice_issued_at, 1, ?) = ? OR substr(credit_note_issued_at, 1, ?) = ?)
                    ORDER BY invoice_number ASC`)
                    .bind(env.ENVIRONMENT, period.length, period, period.length, period).all<InvoiceOrder>()
                : await env.DB.prepare(`SELECT ${INVOICE_ORDER_COLUMNS} FROM shop_orders
                    WHERE environment = ? AND invoice_number IS NOT NULL
                    ORDER BY invoice_number ASC`)
                    .bind(env.ENVIRONMENT).all<InvoiceOrder>();
            const csv = buildInvoicesCsv(rows.results, period);
            return new Response(csv, {
                status: 200,
                headers: {
                    'Content-Type': 'text/csv; charset=utf-8',
                    'Content-Disposition': `attachment; filename="digishot-faktury-${period ?? 'all'}.csv"`,
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                    'Referrer-Policy': 'no-referrer',
                    'X-Frame-Options': 'DENY',
                },
            });
        }
        const invoiceMatch = path.match(/^\/api\/admin\/shop\/orders\/(\d+)\/invoice$/);
        if (invoiceMatch && request.method === 'GET') {
            const id = Number(invoiceMatch[1]);
            const type = new URL(request.url).searchParams.get('type');
            const kind = type === 'proof' || type === 'credit_note' ? type : 'invoice';
            const order = await env.DB.prepare(`SELECT ${INVOICE_ORDER_COLUMNS} FROM shop_orders
                WHERE id = ? AND environment = ?`).bind(id, env.ENVIRONMENT).first<InvoiceOrder>();
            if (kind === 'proof' && !order?.proof_issued_at) return json({ error: 'Proof of purchase not found' }, 404);
            if (!order || (kind === 'credit_note' ? !order.credit_note_number : !order.invoice_number)) {
                return json({ error: kind === 'credit_note' ? 'Credit note not found for this order' : 'Invoice not found for this order' }, 404);
            }
            return new Response(await invoicePdf(env.DB, order, kind), {
                status: 200,
                headers: {
                    'Content-Type': 'application/pdf',
                    'Content-Disposition': `attachment; filename="${invoiceFilename(order, kind)}"`,
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                    'Referrer-Policy': 'no-referrer',
                    'X-Frame-Options': 'DENY',
                },
            });
        }
        const match = path.match(/^\/api\/admin\/shop\/orders\/(\d+)\/(status|retry-email|refund|invoice|proof|credit-note)$/);
        if (match && request.method === 'POST') {
            const body = await readJson(request);
            const id = Number(match[1]);
            if (match[2] === 'invoice' || match[2] === 'proof' || match[2] === 'credit-note') {
                const kind = match[2] === 'credit-note' ? 'credit_note' : match[2];
                const confirmation = { invoice: 'ISSUE_INVOICE', proof: 'ISSUE_PROOF', credit_note: 'CREDIT_NOTE' };
                if (body.confirm !== confirmation[kind]) return json({ error: 'Confirm issuing the document.' }, 400);
                let update;
                if (kind === 'credit_note') {
                    update = env.DB.prepare(`UPDATE shop_orders SET credit_note_issued_at = (SELECT today FROM shop_business_date),
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = ? AND environment = ? AND payment_method IN ('bank_transfer', 'cod')
                          AND invoice_number IS NOT NULL AND credit_note_number IS NULL`).bind(id, env.ENVIRONMENT);
                } else {
                    const sale = body.sale_date;
                    const delivery = body.delivery_date ?? null;
                    const validDate = (value: unknown): value is string => typeof value === 'string'
                        && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
                        && new Date(value).toISOString().slice(0, 10) === value;
                    const prague = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' });
                    const today = prague.format();
                    if (!validDate(sale) || sale > today || (kind === 'proof' && !delivery)
                        || (delivery !== null && (!validDate(delivery) || delivery < sale || delivery > today))) {
                        return json({ error: 'Enter the actual sale and delivery dates in order. Future dates are not allowed.' }, 400);
                    }
                    const created = await env.DB.prepare('SELECT unixepoch(created_at) AS created FROM shop_orders WHERE id = ? AND environment = ?')
                        .bind(id, env.ENVIRONMENT).first<number>('created');
                    if (created === null || sale < prague.format(created * 1000)) {
                        return json({ error: 'Check the order and make sure the sale date is on or after the order date.' }, 409);
                    }
                    const eligible = kind === 'invoice' ? CAN_ISSUE_INVOICE
                        : "o.status = 'paid' AND o.invoice_number IS NOT NULL AND o.delivery_date IS NULL AND o.proof_issued_at IS NULL";
                    update = env.DB.prepare(`UPDATE shop_orders AS o SET ${kind}_issued_at = (SELECT today FROM shop_business_date),
                            sale_date = ?, delivery_date = ?, updated_at = CURRENT_TIMESTAMP
                        WHERE id = ? AND environment = ? AND ${eligible}
                          AND (o.payment_method != 'cod' OR ? IS NOT NULL)
                          AND (sale_date IS NULL OR sale_date = ?)
                          AND (? IS NULL OR o.packeta_exported_at IS NOT NULL)`)
                        .bind(sale, delivery, id, env.ENVIRONMENT, delivery, sale, delivery);
                }
                // RETURNING precedes AFTER triggers, so read the generated number in the same batch.
                const [updated, document] = await env.DB.batch<Partial<InvoiceOrder>>([
                    update,
                    env.DB.prepare(`SELECT invoice_number, invoice_issued_at, credit_note_number, credit_note_issued_at, proof_issued_at FROM shop_orders
                        WHERE id = ? AND environment = ?`).bind(id, env.ENVIRONMENT),
                ]);
                const issued = updated.meta.changes ? document.results[0] : null;
                if (!issued?.[`${kind}_issued_at`]) return json({ error: 'Document cannot be issued. Check the order status and dates.' }, 409);
                if (ctx) {
                    ctx.waitUntil(processOrderNotifications(env).catch(() => {
                        console.error(JSON.stringify({ event: `${kind}_email_processor_failed` }));
                    }));
                }
                return json({ success: true, ...issued });
            }
            if (match[2] === 'refund') {
                if (body.confirm !== 'REFUND') return json({ error: 'Confirm the full Stripe refund.' }, 400);
                return await refundStripeOrder(env, id, ctx);
            }
            if (match[2] === 'status') {
                if (typeof body.previous !== 'string' || typeof body.status !== 'string'
                    || !Object.hasOwn(transitions, body.previous)
                    || !transitions[body.previous].includes(body.status)) return json({ error: 'Invalid status transition' }, 400);
                const result = await env.DB.prepare(`UPDATE shop_orders SET status = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ? AND status = ? AND environment = ?
                    AND packeta_exported_at IS NULL
                    AND (payment_method = 'bank_transfer'
                        OR (status = 'awaiting_payment' AND ? = 'cancelled' AND stripe_session_id IS NULL)) RETURNING id`)
                    .bind(body.status, id, body.previous, env.ENVIRONMENT, body.status).first();
                if (!result && body.previous === 'awaiting_payment' && body.status === 'cancelled') {
                    return await cancelStripeOrder(env, id);
                }
                if (!result) return json({ error: 'Order changed. Refresh before updating.' }, 409);
                if (ctx) {
                    ctx.waitUntil(processOrderNotifications(env).catch(() => {
                        console.error(JSON.stringify({ event: 'order_status_email_processor_failed' }));
                    }));
                }
                return json({ success: true });
            }
            if (body.confirm !== 'RETRY') return json({ error: 'Confirm the retry after checking email delivery. It may duplicate an uncertain email.' }, 400);
            if (body.step !== undefined && (typeof body.step !== 'string' || !['awaiting_payment', 'claimed_payment', 'paid', 'invoice', 'credit_note', 'proof'].includes(body.step))) return json({ error: 'Invalid email step' }, 400);
            const customer = body.step !== undefined;
            const result = await env.DB.prepare(`UPDATE ${customer ? 'shop_customer_notifications' : 'shop_order_notifications'} SET status = 'pending', attempts = 0,
                next_attempt_at = 0, claim_token = NULL, claimed_at = NULL, error_code = NULL
                WHERE order_id = ? AND status IN ('failed', 'uncertain')
                AND order_id IN (SELECT id FROM shop_orders WHERE environment = ?)
                ${customer ? `AND step = ? AND (step IN ('paid', 'invoice', 'credit_note', 'proof') OR step = (SELECT status FROM shop_orders WHERE id = ?))` : ''} RETURNING order_id`)
                .bind(...(customer ? [id, env.ENVIRONMENT, body.step, id] : [id, env.ENVIRONMENT])).first();
            if (!result) return json({ error: 'Notification cannot be retried' }, 409);
            if (ctx) ctx.waitUntil(processOrderNotifications(env));
            return json({ success: true });
        }
        return json({ error: 'Route not found' }, 404);
    } catch (error) {
        if (error instanceof SyntaxError || (error instanceof Error && error.message === 'INVALID_BODY')) return json({ error: 'Invalid or oversized request' }, 400);
        console.error(JSON.stringify({ event: 'shop_admin_failed' }));
        return json({ error: 'Shop operation failed. Check migrations and try again.' }, 503);
    }
}
