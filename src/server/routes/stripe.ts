import Stripe from 'stripe';
import type { ServerEnv } from '../env.ts';
import { processOrderNotifications } from '../lib/order-notifications.ts';
import { hashToken, json, readBodyBytes, readJson, UUID } from '../lib/shop.ts';

export function stripeTestOrigin(url: URL, env: ServerEnv) {
    return (env.ENVIRONMENT === 'preview' && url.origin === 'https://dev.trydigishot.com')
        || (env.ENVIRONMENT === 'local' && ['localhost', '127.0.0.1'].includes(url.hostname));
}

export function stripeCheckoutConfigured(env: ServerEnv) {
    return /^sk_test_[A-Za-z0-9]+$/.test(env.STRIPE_SECRET_KEY ?? '')
        && /^pk_test_[A-Za-z0-9]+$/.test(env.VITE_STRIPE_PUBLISHABLE_KEY ?? '')
        && /^price_[A-Za-z0-9]+$/.test(env.STRIPE_CAMERA_PRICE_ID ?? '')
        && /^whsec_\S+$/.test(env.STRIPE_WEBHOOK_SECRET ?? '');
}

function stripeClient(env: ServerEnv) {
    return new Stripe(env.STRIPE_SECRET_KEY!, { httpClient: Stripe.createFetchHttpClient() });
}

export async function createCheckoutSession(request: Request, env: ServerEnv) {
    const url = new URL(request.url);
    if (!stripeTestOrigin(url, env) || !stripeCheckoutConfigured(env)) return json({ error: 'Checkout unavailable' }, 404);
    if (request.headers.get('Origin') !== url.origin) return json({ error: 'Origin is not allowed' }, 403);
    const { order_id } = await readJson(request);
    const token = request.headers.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (typeof order_id !== 'string' || !UUID.test(order_id) || !token) return json({ error: 'Order not found' }, 404);
    const order = await env.DB.prepare(`SELECT price_cents, shipping_cents, status, stripe_session_id FROM shop_orders
        WHERE request_id = ? AND receipt_hash = ? AND environment = ? AND payment_method = 'stripe'`)
        .bind(order_id, await hashToken(token), env.ENVIRONMENT)
        .first<{ price_cents: number; shipping_cents: number; status: string; stripe_session_id: string | null }>();
    if (!order) return json({ error: 'Order not found' }, 404);
    if (order.status !== 'awaiting_payment') return json({ error: 'Order is no longer payable', code: 'PAYMENT_PENDING' }, 409);

    const stripe = stripeClient(env);
    const previousId = order.stripe_session_id;
    let session = previousId ? await stripe.checkout.sessions.retrieve(previousId) : null;
    if (!session || session.status === 'expired') {
        const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{ price: env.STRIPE_CAMERA_PRICE_ID, quantity: 1 }];
        if (order.shipping_cents > 0) lineItems.push({ quantity: 1, price_data: {
            currency: 'czk', product_data: { name: 'Shipping' }, unit_amount: order.shipping_cents,
        } });
        session = await stripe.checkout.sessions.create({
            mode: 'payment', ui_mode: 'form', submit_type: 'auto', integration_identifier: 'custom_embedded_web_0001',
            billing_address_collection: 'auto', phone_number_collection: { enabled: false }, automatic_tax: { enabled: false },
            adaptive_pricing: { enabled: false }, allowed_payment_method_types: ['card'], line_items: lineItems,
            client_reference_id: order_id, return_url: `${url.origin}/return?session_id={CHECKOUT_SESSION_ID}`,
        }, { idempotencyKey: `checkout:${order_id}:${previousId ?? 'initial'}:${env.STRIPE_CAMERA_PRICE_ID}` });
    }
    if (session.livemode !== false || session.client_reference_id !== order_id || session.currency !== 'czk'
        || session.amount_total !== order.price_cents + order.shipping_cents) {
        return json({ error: 'Stripe price does not match the saved order' }, 409);
    }
    if (session.status === 'complete') return json({ error: 'Payment confirmation pending', code: 'PAYMENT_PENDING' }, 409);
    if (session.status !== 'open' || session.payment_status !== 'unpaid' || !session.client_secret) {
        return json({ error: 'Checkout unavailable' }, 409);
    }
    if (session.id !== previousId) {
        // Concurrent creators receive the same Stripe idempotency result. Associate it
        // before exposing the secret, while the order is still payable.
        const saved = await env.DB.prepare(`UPDATE shop_orders SET stripe_session_id = ?
            WHERE request_id = ? AND environment = ? AND payment_method = 'stripe' AND status = 'awaiting_payment'
              AND (stripe_session_id IS ? OR stripe_session_id = ?)`)
            .bind(session.id, order_id, env.ENVIRONMENT, previousId, session.id).run();
        if (!saved.meta.changes) return json({ error: 'Order changed. Refresh checkout.' }, 409);
    }
    return json({ client_secret: session.client_secret });
}

export async function handleStripeWebhook(request: Request, env: ServerEnv, ctx?: ExecutionContext) {
    if (!stripeTestOrigin(new URL(request.url), env) || !env.STRIPE_SECRET_KEY?.startsWith('sk_test_')
        || !env.STRIPE_WEBHOOK_SECRET) return json({ error: 'Not found' }, 404);
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    const signature = request.headers.get('Stripe-Signature');
    if (!signature) return json({ error: 'Invalid signature' }, 400);
    let event: Stripe.Event;
    try {
        event = await stripeClient(env).webhooks.constructEventAsync(await readBodyBytes(request, 128 * 1024),
            signature, env.STRIPE_WEBHOOK_SECRET, undefined, Stripe.createSubtleCryptoProvider());
    } catch {
        return json({ error: 'Invalid webhook' }, 400);
    }
    if (event.livemode === false && (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded')) {
        const session = event.data.object;
        if (session.livemode === false && session.mode === 'payment' && session.status === 'complete'
            && session.payment_status === 'paid' && session.currency === 'czk' && session.client_reference_id
            && Number.isSafeInteger(session.amount_total)) {
            const result = await env.DB.prepare(`UPDATE shop_orders SET status = 'paid', updated_at = CURRENT_TIMESTAMP
                WHERE request_id = ? AND environment = ? AND stripe_session_id = ? AND payment_method = 'stripe'
                  AND status = 'awaiting_payment' AND price_cents + shipping_cents = ?`)
                .bind(session.client_reference_id, env.ENVIRONMENT, session.id, session.amount_total).run();
            if (result.meta.changes && ctx) ctx.waitUntil(processOrderNotifications(env).catch(() => {
                console.error(JSON.stringify({ event: 'order_status_email_processor_failed' }));
            }));
        }
    }
    return json({ received: true });
}
