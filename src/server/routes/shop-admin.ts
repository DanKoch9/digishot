import type { ServerEnv } from '../env.ts';
import { requireAdminSession } from '../lib/admin-session.ts';
import { getShopSettings, getShopStock, json, orderNumber, readJson, validateSettings, VARIANTS, type ShopOrder, type ShopStock } from '../lib/shop.ts';
import { processOrderNotifications } from '../lib/order-notifications.ts';
import { createPacketaShipment, fetchPacketaLabelPdf, packetaApiConfigured, processPacketaShipments } from '../lib/packeta.ts';
import { cancelStripeOrder, refundStripeOrder } from './stripe.ts';

type AdminOrder = Pick<ShopOrder, 'id' | 'variant' | 'status' | 'name' | 'email' | 'phone' | 'street' | 'city'
    | 'postal_code' | 'note' | 'packeta_point_id' | 'packeta_point_name' | 'packeta_packet_id' | 'packeta_barcode'
    | 'packeta_status' | 'packeta_error' | 'price_cents' | 'shipping_cents'
    | 'variable_symbol' | 'due_date' | 'created_at' | 'payment_method'>
    & { has_stripe_session: number; stripe_refunded_cents: number; stripe_refund_status: string | null; stripe_disputed: number;
        notification_status: string; notification_error: string | null };

const transitions: Record<string, string[]> = {
    awaiting_payment: ['paid', 'cancelled'],
    claimed_payment: ['paid', 'cancelled'],
    paid: ['shipped', 'cancelled'],
    shipped: [],
    cancelled: [],
};

export async function handleShopAdmin(request: Request, env: ServerEnv, ctx?: ExecutionContext): Promise<Response> {
    const denied = await requireAdminSession(request, env);
    if (denied) return denied;
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    try {
        if (path === '/api/admin/shop/process-emails' && request.method === 'POST') {
            return json({ success: true, emails: await processOrderNotifications(env) });
        }
        if (path === '/api/admin/shop/stock' && request.method === 'GET') {
            return json({ stock: await getShopStock(env) });
        }
        if (path === '/api/admin/shop/stock/restock' && request.method === 'POST') {
            const { variant, quantity, version } = await readJson(request);
            if (typeof variant !== 'string' || !VARIANTS.includes(variant)
                || typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity <= 0
                || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
                return json({ error: 'Select a product and enter a positive whole number.' }, 400);
            }
            // Only restocks advance the version, so an order can never invalidate a restock.
            const item = await env.DB.prepare(`UPDATE shop_stock SET quantity = quantity + ?, version = version + 1
                WHERE variant = ? AND version = ? AND quantity <= ? RETURNING variant, quantity, version`)
                .bind(quantity, variant, version, Number.MAX_SAFE_INTEGER - quantity).first<ShopStock>();
            return item ? json({ item }) : json({ error: 'Stock changed or the total is too large. Refresh before restocking.' }, 409);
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
            if (status !== null && !Object.hasOwn(transitions, status)) return json({ error: 'Invalid order status' }, 400);
            // Keep receipt credentials, request IDs and unrelated future columns out of the dashboard response.
            const orders = await env.DB.prepare(`SELECT o.id, o.variant, o.status, o.name, o.email, o.phone,
                o.street, o.city, o.postal_code, o.note, o.packeta_point_id, o.packeta_point_name,
                o.packeta_packet_id, o.packeta_barcode, o.packeta_status, o.packeta_error, o.price_cents, o.shipping_cents,
                o.variable_symbol, o.due_date, o.created_at, o.payment_method, o.stripe_session_id IS NOT NULL AS has_stripe_session,
                o.stripe_refunded_cents, o.stripe_refund_status, o.stripe_disputed,
                n.status AS notification_status, n.error_code AS notification_error
                FROM shop_orders o JOIN shop_order_notifications n ON n.order_id = o.id
                WHERE o.environment = ? AND o.id < ? AND o.status ${status === null ? '!=' : '='} ?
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
        const labelMatch = path.match(/^\/api\/admin\/shop\/orders\/(\d+)\/packeta-label$/);
        if (labelMatch && request.method === 'GET') {
            if (!packetaApiConfigured(env)) return json({ error: 'Packeta API is not configured' }, 503);
            const id = Number(labelMatch[1]);
            const order = await env.DB.prepare(`SELECT id, packeta_packet_id FROM shop_orders
                WHERE id = ? AND environment = ?`).bind(id, env.ENVIRONMENT)
                .first<{ id: number; packeta_packet_id: string | null }>();
            if (!order?.packeta_packet_id) return json({ error: 'Packeta shipment not found for this order' }, 404);
            const format = new URL(request.url).searchParams.get('format') || 'A6 on A6';
            const pdf = await fetchPacketaLabelPdf(env, order.packeta_packet_id, format);
            if (!pdf) return json({ error: 'Could not download Packeta label. Please try again.' }, 502);
            return new Response(pdf, {
                status: 200,
                headers: {
                    'Content-Type': 'application/pdf',
                    'Content-Disposition': `attachment; filename="packeta-${orderNumber(order)}.pdf"`,
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                    'Referrer-Policy': 'no-referrer',
                    'X-Frame-Options': 'DENY',
                },
            });
        }
        const match = path.match(/^\/api\/admin\/shop\/orders\/(\d+)\/(status|retry-email|refund|packeta)$/);
        if (match && request.method === 'POST') {
            const body = await readJson(request);
            const id = Number(match[1]);
            if (match[2] === 'packeta') {
                if (!packetaApiConfigured(env)) return json({ error: 'Packeta API password is not configured.' }, 503);
                const retryUncertain = body.confirm === 'RETRY';
                const current = await env.DB.prepare(`SELECT packeta_status FROM shop_orders WHERE id = ? AND environment = ?`)
                    .bind(id, env.ENVIRONMENT).first<{ packeta_status: string | null }>();
                if (current?.packeta_status === 'uncertain' && !retryUncertain) {
                    return json({ error: 'Check Packeta Client Section first before retrying an uncertain shipment.' }, 400);
                }
                const result = await createPacketaShipment(env, id, { retryUncertain });
                if (result.outcome === 'not_eligible') return json({ error: 'Order is not eligible for Packeta shipment creation.' }, 409);
                if (result.outcome === 'created') return json({ success: true, ...result });
                return json({ error: result.packeta_error || 'Packeta shipment creation failed.', ...result }, 502);
            }
            if (match[2] === 'refund') {
                if (body.confirm !== 'REFUND') return json({ error: 'Confirm the full Stripe refund.' }, 400);
                return await refundStripeOrder(env, id);
            }
            if (match[2] === 'status') {
                if (typeof body.previous !== 'string' || typeof body.status !== 'string'
                    || !Object.hasOwn(transitions, body.previous)
                    || !transitions[body.previous].includes(body.status)) return json({ error: 'Invalid status transition' }, 400);
                const result = await env.DB.prepare(`UPDATE shop_orders SET status = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ? AND status = ? AND environment = ?
                    AND (payment_method = 'bank_transfer'
                        OR (status = 'paid' AND ? = 'shipped' AND stripe_refund_requested_at IS NULL
                            AND stripe_refunded_cents = 0 AND stripe_disputed = 0)
                        OR (status = 'awaiting_payment' AND ? = 'cancelled' AND stripe_session_id IS NULL)) RETURNING id`)
                    .bind(body.status, id, body.previous, env.ENVIRONMENT, body.status, body.status).first();
                if (!result && body.previous === 'awaiting_payment' && body.status === 'cancelled') {
                    return await cancelStripeOrder(env, id);
                }
                if (!result) return json({ error: 'Order changed. Refresh before updating.' }, 409);
                if (ctx) {
                    ctx.waitUntil(processOrderNotifications(env).catch(() => {
                        console.error(JSON.stringify({ event: 'order_status_email_processor_failed' }));
                    }));
                    if (body.status === 'paid') {
                        ctx.waitUntil(processPacketaShipments(env).catch(() => {
                            console.error(JSON.stringify({ event: 'packeta_status_processor_failed' }));
                        }));
                    }
                }
                return json({ success: true });
            }
            if (body.confirm !== 'RETRY') return json({ error: 'Confirm the retry after checking email delivery. It may duplicate an uncertain email.' }, 400);
            if (body.step !== undefined && (typeof body.step !== 'string' || !['awaiting_payment', 'claimed_payment', 'paid', 'shipped'].includes(body.step))) return json({ error: 'Invalid email step' }, 400);
            const customer = body.step !== undefined;
            const result = await env.DB.prepare(`UPDATE ${customer ? 'shop_customer_notifications' : 'shop_order_notifications'} SET status = 'pending', attempts = 0,
                next_attempt_at = 0, claim_token = NULL, claimed_at = NULL, error_code = NULL
                WHERE order_id = ? AND status IN ('failed', 'uncertain')
                AND order_id IN (SELECT id FROM shop_orders WHERE environment = ?)
                ${customer ? 'AND step = ? AND step = (SELECT status FROM shop_orders WHERE id = ?)' : ''} RETURNING order_id`)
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
