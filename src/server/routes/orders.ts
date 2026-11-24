import type { ServerEnv } from '../env.ts';
import { checkNativeRateLimit, checkDailyRateLimit, getClientIp, hasApprovedOrigin, hasApprovedRequestHost, verifyTurnstile } from '../lib/security.ts';
import { cleanString, getShopSettings, hashToken, json, ORDER_PAYMENT_COLUMNS, paymentDetails, readJson, RECEIPT_TOKEN, shopAvailability, UUID, VARIANTS, type OrderPayment } from '../lib/shop.ts';
import { processOrderNotifications } from '../lib/order-notifications.ts';
import { createPaymentDraft, verifyPaymentDraft } from '../lib/order-draft.ts';

function customer(body: Record<string, unknown>) {
    const fields = {
        name: cleanString(body.name, 100, 2), email: cleanString(body.email, 254, 3),
        phone: cleanString(body.phone, 30, 9), street: cleanString(body.street, 160, 3),
        city: cleanString(body.city, 100, 2), postal_code: cleanString(body.postal_code, 6, 5),
        note: cleanString(typeof body.note === 'string' ? body.note.replace(/[\r\n]+/g, ' ') : body.note ?? '', 500, 0),
    };
    if (Object.values(fields).some(value => value === null)
        || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(fields.email!)
        || !/^\+?[\d ()-]{9,30}$/.test(fields.phone!) || !/^\d{9,15}$/.test(fields.phone!.replace(/\D/g, ''))
        || !/\d/.test(fields.street!) || !/^\d{3}\s?\d{2}$/.test(fields.postal_code!)
        || body.country !== 'CZ' || typeof body.variant !== 'string' || !VARIANTS.includes(body.variant)
        || body.accept_terms !== true || (body.language !== undefined && body.language !== 'cz' && body.language !== 'en')) return null;
    return fields as { [K in keyof typeof fields]: string };
}

export async function handleOrderRequest(request: Request, env: ServerEnv, ctx?: ExecutionContext): Promise<Response> {
    if (!hasApprovedRequestHost(request, env)) return json({ error: 'Host is not allowed' }, 403);
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    const isPreview = request.method === 'POST' && path === '/api/orders/preview';
    const isPost = request.method === 'POST' && (path === '/api/orders' || isPreview);
    const receipt = path.match(/^\/api\/orders\/([0-9a-f-]{36})$/i);
    if (!(isPost || (request.method === 'GET' && (path === '/api/shop/config' || receipt)))) {
        return json({ error: 'Method not allowed' }, 405);
    }
    if (isPost && !hasApprovedOrigin(request, env)) return json({ error: 'Origin is not allowed' }, 403);
    try {
        const method = isPost ? 'POST' : 'GET';
        if (!await checkNativeRateLimit(isPost ? env.WAITLIST_POST_LIMITER : env.WAITLIST_GET_LIMITER,
            `${isPost ? 'post' : 'get'}:orders:${getClientIp(request, env)}`, env)) {
            const response = json({ error: 'Too many requests. Please try again shortly.' }, 429);
            response.headers.set('Retry-After', '60');
            return response;
        }
        await checkDailyRateLimit(method, env);
        if (receipt) {
            const token = request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1] || '';
            if (!UUID.test(receipt[1]) || !RECEIPT_TOKEN.test(token)) return json({ error: 'Order not found' }, 404);
            const order = await env.DB.prepare(`SELECT ${ORDER_PAYMENT_COLUMNS} FROM shop_orders
                WHERE request_id = ? AND receipt_hash = ? AND environment = ?`)
                .bind(receipt[1], await hashToken(token), env.ENVIRONMENT).first<OrderPayment>();
            return order ? json({ order: paymentDetails(order) }) : json({ error: 'Order not found' }, 404);
        }
        const settings = await getShopSettings(env);
        const availability = shopAvailability(settings.enabled, env.SHOP_OPENS_AT);
        if (!isPost) return json({ version: settings.version, ...availability,
            price_cents: settings.price_cents, shipping_cents: settings.shipping_cents, currency: 'CZK',
            country: 'CZ', sitekey: env.TURNSTILE_SITEKEY || '', test: env.ENVIRONMENT !== 'production' });

        const body = await readJson(request);
        const requestId = typeof body.request_id === 'string' ? body.request_id : '';
        const token = typeof body.receipt_token === 'string' ? body.receipt_token : '';
        if (!UUID.test(requestId) || !RECEIPT_TOKEN.test(token)) return json({ error: 'Invalid order reference' }, 400);
        const tokenHash = await hashToken(token);
        const existing = await env.DB.prepare(`SELECT ${ORDER_PAYMENT_COLUMNS}, receipt_hash = ? AS authenticated
            FROM shop_orders WHERE request_id = ? AND environment = ?`)
            .bind(tokenHash, requestId, env.ENVIRONMENT).first<OrderPayment & { authenticated: number }>();
        // A lost response can be retried after a single-use Turnstile token was spent.
        if (existing) return existing.authenticated === 1
            ? json({ order: paymentDetails(existing) }) : json({ error: 'Order reference already used' }, 409);
        const details = customer(body);
        if (!details) return json({ error: 'Please check your contact and Czech shipping details and accept the order terms.' }, 400);
        const customerHash = await hashToken(JSON.stringify({ ...details, variant: body.variant, language: body.language ?? 'cz' }));
        if (!isPreview && body.payment_draft !== undefined) {
            if (body.payment_confirmed !== true) return json({ error: 'Confirm that you sent the payment.' }, 400);
            const payment = await verifyPaymentDraft(body.payment_draft, env, requestId, tokenHash, customerHash);
            if (!payment) return json({ error: 'Payment details expired or changed. Please contact us if you already paid.' }, 409);
            const result = await env.DB.batch([
                env.DB.prepare(`INSERT INTO shop_orders (request_id, receipt_hash, variant, name, email, phone, street, city,
                    postal_code, country, note, price_cents, shipping_cents, iban, recipient, message_template, vs_prefix,
                    constant_symbol, specific_symbol, due_date, environment, language)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'CZ', ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
                    ON CONFLICT(request_id) DO NOTHING`)
                    .bind(requestId, tokenHash, payment.variant, details.name, details.email.toLowerCase(), details.phone,
                        details.street, details.city, details.postal_code.replace(/\s/g, ''), details.note,
                        payment.price_cents, payment.shipping_cents, payment.iban, payment.recipient, payment.message_template,
                        payment.constant_symbol, payment.specific_symbol, payment.due_date, env.ENVIRONMENT, body.language ?? 'cz'),
                // The legacy insert trigger assigns an ID-based symbol. Replace it in the same transaction
                // before either notifications or receipts can observe the committed order.
                env.DB.prepare(`UPDATE shop_orders SET variable_symbol = ?
                    WHERE request_id = ? AND receipt_hash = ? AND environment = ?`)
                    .bind(payment.variable_symbol, requestId, tokenHash, env.ENVIRONMENT),
                env.DB.prepare(`SELECT ${ORDER_PAYMENT_COLUMNS} FROM shop_orders
                    WHERE request_id = ? AND receipt_hash = ? AND environment = ?`).bind(requestId, tokenHash, env.ENVIRONMENT),
            ]);
            const order = result[2].results[0] as OrderPayment;
            if (ctx) ctx.waitUntil(processOrderNotifications(env).catch(() => {
                console.error(JSON.stringify({ event: 'order_notification_processor_failed' }));
            }));
            return json({ order: paymentDetails(order) }, 201);
        }
        if (!availability.enabled) return json({ error: 'Orders are currently unavailable', code: 'SHOP_NOT_OPEN', ...availability }, 503);
        if (body.version !== settings.version) return json({ error: 'The price or payment settings changed. Review the updated total before ordering.', code: 'PRICE_CHANGED' }, 409);
        const verified = await verifyTurnstile(body['cf-turnstile-response'], request, env, 'camera_order');
        if (!verified.success) return json({ error: verified.message }, verified.status);
        if (isPreview) return json(await createPaymentDraft(env, settings, requestId, tokenHash, customerHash, body.variant as string));
        const result = await env.DB.batch([
            env.DB.prepare(`INSERT INTO shop_orders (request_id, receipt_hash, variant, name, email, phone, street, city,
                postal_code, country, note, price_cents, shipping_cents, iban, recipient, message_template, vs_prefix,
                constant_symbol, specific_symbol, due_date, environment, language)
                SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CZ', ?, price_cents, shipping_cents, iban, recipient,
                    message_template, vs_prefix, constant_symbol, specific_symbol, date('now', '+' || due_days || ' days'), ?, ?
                FROM shop_settings WHERE id = 1 AND version = ? AND enabled = 1
                ON CONFLICT(request_id) DO NOTHING`)
                .bind(requestId, tokenHash, body.variant, details.name, details.email.toLowerCase(), details.phone,
                    details.street, details.city, details.postal_code.replace(/\s/g, ''), details.note,
                    env.ENVIRONMENT, body.language ?? 'cz', settings.version),
            env.DB.prepare(`SELECT ${ORDER_PAYMENT_COLUMNS} FROM shop_orders
                WHERE request_id = ? AND receipt_hash = ? AND environment = ?`).bind(requestId, tokenHash, env.ENVIRONMENT),
        ]);
        const order = result[1].results[0] as OrderPayment | undefined;
        if (!order) return json({ error: 'Settings changed. Review your order and try again.', code: 'PRICE_CHANGED' }, 409);
        // The trigger already queued notification durably. Cron recovers known failures.
        if (ctx) ctx.waitUntil(processOrderNotifications(env).catch(() => {
            console.error(JSON.stringify({ event: 'order_notification_processor_failed' }));
        }));
        return json({ order: paymentDetails(order) }, 201);
    } catch (error) {
        if (error instanceof SyntaxError || (error instanceof Error && error.message === 'INVALID_BODY')) {
            return json({ error: 'Invalid or oversized request' }, 400);
        }
        console.error(JSON.stringify({ event: 'order_request_failed' }));
        return json({ error: 'Orders are temporarily unavailable. Please try again.' }, 503);
    }
}
