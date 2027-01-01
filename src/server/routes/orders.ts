import type { ServerEnv } from '../env.ts';
import { checkNativeRateLimit, checkDailyRateLimit, DailyLimitExceededError, getClientIp, hasApprovedOrigin, hasApprovedRequestHost, verifyTurnstile } from '../lib/security.ts';
import { cleanString, getShopSettings, getShopStock, hashToken, json, ORDER_PAYMENT_COLUMNS, packetaWidgetConfigured, paymentDetails, readJson, RECEIPT_TOKEN, shopAvailability, UUID, validIban, VARIANTS, type OrderPayment } from '../lib/shop.ts';
import { processOrderNotifications } from '../lib/order-notifications.ts';
import { verifyPaymentDraft } from '../lib/order-draft.ts';
import { createCheckoutSession, stripeCheckoutConfigured, STRIPE_HOLD_SECONDS } from './stripe.ts';

// Keep previous public/terms PDFs available for delayed confirmations and retries.
const TERMS_VERSION = '2027-01-01';

function customer(body: Record<string, unknown>, requirePacketa = false) {
    const hasPacketaId = body.packeta_point_id !== undefined && body.packeta_point_id !== '';
    const hasPacketaName = body.packeta_point_name !== undefined && body.packeta_point_name !== '';
    const packetaProvided = hasPacketaId || hasPacketaName;
    if ((requirePacketa || packetaProvided) && (!hasPacketaId || !hasPacketaName)) return null;
    const fields = {
        name: cleanString(body.name, 100, 2), email: cleanString(body.email, 254, 3),
        phone: cleanString(body.phone, 30, 9), street: cleanString(body.street, 160, packetaProvided ? 2 : 3),
        city: cleanString(body.city, 100, 2), postal_code: cleanString(body.postal_code, 6, 5),
        note: cleanString(typeof body.note === 'string' ? body.note.replace(/[\r\n]+/g, ' ') : body.note ?? '', 500, 0),
        packeta_point_id: packetaProvided ? cleanString(body.packeta_point_id, 12, 1) : '',
        packeta_point_name: packetaProvided ? cleanString(body.packeta_point_name, 200, 2) : '',
    };
    if (Object.values(fields).some(value => value === null)
        || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(fields.email!)
        || !/^\+?[\d ()-]{9,30}$/.test(fields.phone!) || !/^\d{9,15}$/.test(fields.phone!.replace(/\D/g, ''))
        || (!packetaProvided && !/\d/.test(fields.street!)) || !/^\d{3}\s?\d{2}$/.test(fields.postal_code!)
        || (packetaProvided && !/^\d{1,12}$/.test(fields.packeta_point_id!))
        || (body.country !== 'CZ' && body.country !== 'SK') || typeof body.variant !== 'string' || !VARIANTS.includes(body.variant)
        || body.accept_terms !== true || (body.language !== undefined && body.language !== 'cz' && body.language !== 'en')) return null;
    return fields as { [K in keyof typeof fields]: string };
}

export async function handleOrderRequest(request: Request, env: ServerEnv, ctx?: ExecutionContext): Promise<Response> {
    if (!hasApprovedRequestHost(request, env)) return json({ error: 'Host is not allowed' }, 403);
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    const receipt = path.match(/^\/api\/orders\/([0-9a-f-]{36})(\/claim-payment)?$/i);
    const isClaim = request.method === 'POST' && !!receipt?.[2];
    const checkout = path === '/api/create-checkout-session';
    const isPost = request.method === 'POST' && (path === '/api/orders' || checkout || isClaim);
    if (!(isPost || (request.method === 'GET' && (path === '/api/shop/config' || (receipt && !receipt[2]))))) {
        return json({ error: 'Method not allowed' }, 405);
    }
    if (isPost && !hasApprovedOrigin(request, env)) return json({ error: 'Origin is not allowed' }, 403);
    try {
        const bucket = checkout ? 'checkout' : receipt ? 'receipt' : isPost ? 'order' : 'config';
        if (!await checkNativeRateLimit(isPost ? env.SHOP_POST_LIMITER : env.SHOP_GET_LIMITER,
            `${isPost ? 'post' : 'get'}:shop:${bucket}:${getClientIp(request, env)}`, env)) {
            const response = json({ error: 'Too many requests. Please try again shortly.' }, 429);
            response.headers.set('Retry-After', '60');
            return response;
        }
        if (checkout) return await createCheckoutSession(request, env);
        const bankEnabled = env.BANK_TRANSFER_ENABLED === 'true';
        if (receipt) {
            const token = request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1] || '';
            if (!UUID.test(receipt[1]) || !RECEIPT_TOKEN.test(token)) return json({ error: 'Order not found' }, 404);
            const key = [receipt[1], await hashToken(token), env.ENVIRONMENT];
            const select = env.DB.prepare(`SELECT ${ORDER_PAYMENT_COLUMNS} FROM shop_orders
                WHERE request_id = ? AND receipt_hash = ? AND environment = ?`).bind(...key);
            if (isClaim) {
                if (!bankEnabled) return json({ error: 'Payment method unavailable.' }, 409);
                const [updated, selected] = await env.DB.batch([
                    env.DB.prepare(`UPDATE shop_orders SET status = 'claimed_payment', updated_at = CURRENT_TIMESTAMP
                        WHERE request_id = ? AND receipt_hash = ? AND environment = ? AND status = 'awaiting_payment'
                            AND payment_method = 'bank_transfer'`)
                        .bind(...key),
                    select,
                ]);
                const order = selected.results[0] as OrderPayment | undefined;
                if (!order) return json({ error: 'Order not found' }, 404);
                if (order.payment_method !== 'bank_transfer') return json({ error: 'Bank transfer required' }, 409);
                if (updated.meta.changes && ctx) ctx.waitUntil(processOrderNotifications(env).catch(() => {
                    console.error(JSON.stringify({ event: 'order_status_email_processor_failed' }));
                }));
                return json({ order: paymentDetails(order, env) });
            }
            const order = await select.first<OrderPayment>();
            return order ? json({ order: paymentDetails(order, env) }) : json({ error: 'Order not found' }, 404);
        }
        const settings = await getShopSettings(env);
        const stripeEnabled = env.STRIPE_CHECKOUT_ENABLED === 'true';
        const stripeConfigured = stripeCheckoutConfigured(env);
        const qrEnabled = bankEnabled && stripeEnabled && stripeConfigured
            && (env.ENVIRONMENT === 'preview' || env.ENVIRONMENT === 'local') && validIban(settings.iban);
        const packetaConfigured = packetaWidgetConfigured(env);
        // Packeta accepts only whole CZK for cash on delivery.
        const codEnabled = packetaConfigured && (settings.price_cents + settings.shipping_cents) % 100 === 0;
        const codOnly = !stripeEnabled && !bankEnabled && codEnabled;
        const canPay = stripeEnabled ? stripeConfigured : bankEnabled || codEnabled;
        const availability = shopAvailability(canPay ? settings.enabled : 0, env.SHOP_OPENS_AT);
        if (!isPost) {
            const stock = await getShopStock(env);
            return json({ version: settings.version, ...availability,
                ...(stripeConfigured && { stripe_publishable_key: env.VITE_STRIPE_PUBLISHABLE_KEY, stripe_checkout_enabled: stripeEnabled }),
                ...(qrEnabled && { qr_enabled: true }),
                ...(codOnly && { cod_only: true }),
                ...(packetaConfigured && { packeta_api_key: env.PACKETA_API_KEY!.trim(), cod_enabled: codEnabled }),
                price_cents: settings.price_cents, shipping_cents: settings.shipping_cents, currency: 'CZK',
                country: 'CZ', sitekey: env.TURNSTILE_SITEKEY || '', test: env.ENVIRONMENT !== 'production',
                total_stock: stock.reduce((total, { quantity }) => total + Math.max(0, quantity), 0),
                stock: Object.fromEntries(stock.map(({ variant, quantity }) => [variant, Math.min(6, Math.max(0, quantity))])) });
        }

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
            ? json({ order: paymentDetails(existing, env) }) : json({ error: 'Order reference already used' }, 409);
        const isLegacyDraft = body.payment_draft !== undefined;
        const selected = body.payment_method;
        const selectable = (selected === 'cod' && codEnabled)
            || (selected === 'stripe' && stripeEnabled && stripeConfigured)
            || (selected === 'bank_transfer' && qrEnabled);
        if ((isLegacyDraft && !bankEnabled) || (selected !== undefined && (isLegacyDraft || !selectable))) {
            return json({ error: 'Payment method unavailable.' }, 400);
        }
        const details = customer(body, !isLegacyDraft && packetaConfigured);
        if (!details) return json({ error: 'Please check your contact and shipping details and accept the order terms.' }, 400);
        // Honor references already shown to customers using the previous checkout.
        if (isLegacyDraft) {
            if (body.country !== 'CZ') return json({ error: 'Invalid legacy shipping country.' }, 400);
            if (body.payment_confirmed !== true) return json({ error: 'Confirm that you sent the payment.' }, 400);
            const customerHash = await hashToken(JSON.stringify({
                name: details.name, email: details.email, phone: details.phone,
                street: details.street, city: details.city, postal_code: details.postal_code,
                note: details.note, variant: body.variant, language: body.language ?? 'cz',
            }));
            const payment = await verifyPaymentDraft(body.payment_draft, env, requestId, tokenHash, customerHash);
            if (!payment) return json({ error: 'Payment details expired or changed. Please contact us if you already paid.' }, 409);
            const result = await env.DB.batch([
                env.DB.prepare(`INSERT INTO shop_orders (request_id, receipt_hash, variant, name, email, phone, street, city,
                    postal_code, country, note, price_cents, shipping_cents, iban, recipient, message_template, vs_prefix,
                    variable_symbol, constant_symbol, specific_symbol, due_date, environment, language, terms_version, status)
                    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CZ', ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, 'claimed_payment'
                    WHERE NOT EXISTS (SELECT 1 FROM shop_orders WHERE request_id = ?)`)
                    .bind(requestId, tokenHash, payment.variant, details.name, details.email.toLowerCase(), details.phone,
                        details.street, details.city, details.postal_code.replace(/\s/g, ''), details.note,
                        payment.price_cents, payment.shipping_cents, payment.iban, payment.recipient, payment.message_template,
                        payment.variable_symbol, payment.constant_symbol, payment.specific_symbol, payment.due_date,
                        env.ENVIRONMENT, body.language ?? 'cz', TERMS_VERSION, requestId),
                env.DB.prepare(`SELECT ${ORDER_PAYMENT_COLUMNS} FROM shop_orders
                    WHERE request_id = ? AND receipt_hash = ? AND environment = ?`).bind(requestId, tokenHash, env.ENVIRONMENT),
            ]);
            const order = result[1].results[0] as OrderPayment | undefined;
            if (!order) return json({ error: 'Order reference already used' }, 409);
            if (ctx) ctx.waitUntil(processOrderNotifications(env).catch(() => {
                console.error(JSON.stringify({ event: 'order_notification_processor_failed' }));
            }));
            return json({ order: paymentDetails(order, env) }, 201);
        }
        if (!availability.enabled) return json({ error: 'Orders are currently unavailable', code: 'SHOP_NOT_OPEN', ...availability }, 503);
        const method = selected ?? (stripeEnabled ? 'stripe' : bankEnabled ? 'bank_transfer' : null);
        if (!method) return json({ error: 'Choose a payment method.' }, 400);
        if (body.version !== settings.version) return json({ error: 'The price or payment settings changed. Review the updated total before ordering.', code: 'PRICE_CHANGED' }, 409);
        const verified = await verifyTurnstile(body['cf-turnstile-response'], request, env, 'camera_order');
        if (!verified.success) return json({ error: verified.message }, verified.status);
        await checkDailyRateLimit(env);
        const result = await env.DB.batch([
            env.DB.prepare(`INSERT INTO shop_orders (request_id, receipt_hash, variant, name, email, phone, street, city,
                postal_code, country, note, price_cents, shipping_cents, iban, recipient, message_template, vs_prefix,
                constant_symbol, specific_symbol, due_date, environment, language, payment_method, stripe_expires_at,
                packeta_point_id, packeta_point_name, terms_version)
                SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, price_cents, shipping_cents, iban, recipient,
                    message_template, '', constant_symbol, specific_symbol, date('now', '+' || due_days || ' days'), ?, ?, ?, unixepoch() + ?, ?, ?, ?
                FROM shop_settings WHERE id = 1 AND version = ? AND enabled = 1
                    AND NOT EXISTS (SELECT 1 FROM shop_orders WHERE request_id = ?)`)
                .bind(requestId, tokenHash, body.variant, details.name, details.email.toLowerCase(), details.phone,
                    details.street, details.city, details.postal_code.replace(/\s/g, ''), body.country, details.note,
                    env.ENVIRONMENT, body.language ?? 'cz', method,
                    method === 'stripe' ? STRIPE_HOLD_SECONDS : null, details.packeta_point_id, details.packeta_point_name,
                    TERMS_VERSION, settings.version, requestId),
            env.DB.prepare(`SELECT ${ORDER_PAYMENT_COLUMNS} FROM shop_orders
                WHERE request_id = ? AND receipt_hash = ? AND environment = ?`).bind(requestId, tokenHash, env.ENVIRONMENT),
        ]);
        const order = result[1].results[0] as OrderPayment | undefined;
        if (!order) return json({ error: 'Settings changed. Review your order and try again.', code: 'PRICE_CHANGED' }, 409);
        // The trigger already queued notification durably. Cron recovers known failures.
        if (ctx) ctx.waitUntil(processOrderNotifications(env).catch(() => {
            console.error(JSON.stringify({ event: 'order_notification_processor_failed' }));
        }));
        return json({ order: paymentDetails(order, env) }, 201);
    } catch (error) {
        if (error instanceof DailyLimitExceededError) {
            const response = json({ error: 'Daily order limit reached. Please try again later.' }, 429);
            response.headers.set('Retry-After', String(error.retryAfter));
            return response;
        }
        if (error instanceof SyntaxError || (error instanceof Error && error.message === 'INVALID_BODY')) {
            return json({ error: 'Invalid or oversized request' }, 400);
        }
        if (error instanceof Error && error.message.includes('SHOP_OUT_OF_STOCK')) {
            return json({ error: 'This colour is out of stock. Choose another colour.', code: 'OUT_OF_STOCK' }, 409);
        }
        console.error(JSON.stringify({ event: 'order_request_failed' }));
        return json({ error: 'Orders are temporarily unavailable. Please try again.' }, 503);
    }
}
