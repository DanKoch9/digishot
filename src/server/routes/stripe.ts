import Stripe from 'stripe';
import type { ServerEnv } from '../env.ts';
import { processOrderNotifications } from '../lib/order-notifications.ts';
import { processPacketaShipments } from '../lib/packeta.ts';
import { hasApprovedRequestHost } from '../lib/security.ts';
import { hashToken, json, readBodyBytes, readJson, UUID } from '../lib/shop.ts';

export const STRIPE_HOLD_SECONDS = 30 * 60;

function stripeServerConfigured(env: ServerEnv) {
    const mode = env.ENVIRONMENT === 'production' ? 'live' : 'test';
    return ['production', 'preview', 'local'].includes(env.ENVIRONMENT)
        && new RegExp(`^(?:sk|rk)_${mode}_[A-Za-z0-9]+$`).test(env.STRIPE_SECRET_KEY ?? '')
        && /^whsec_\S+$/.test(env.STRIPE_WEBHOOK_SECRET ?? '');
}

export function stripeCheckoutConfigured(env: ServerEnv) {
    const mode = env.ENVIRONMENT === 'production' ? 'live' : 'test';
    return stripeServerConfigured(env)
        && new RegExp(`^pk_${mode}_[A-Za-z0-9]+$`).test(env.VITE_STRIPE_PUBLISHABLE_KEY ?? '');
}

function stripeClient(env: ServerEnv) {
    return new Stripe(env.STRIPE_SECRET_KEY!, {
        httpClient: Stripe.createFetchHttpClient(), timeout: 5000, maxNetworkRetries: 0,
    });
}

type PendingOrder = {
    request_id: string; price_cents: number; shipping_cents: number;
    stripe_session_id: string | null; stripe_expires_at: number;
};

function matchesSession(session: Stripe.Checkout.Session, env: ServerEnv, orderId: string) {
    return session.livemode === (env.ENVIRONMENT === 'production') && session.mode === 'payment'
        && session.client_reference_id === orderId && session.currency === 'czk'
        && Number.isSafeInteger(session.amount_total);
}

function logStripeError(event: string, error: unknown) {
    const requestId = error instanceof Stripe.errors.StripeError ? error.requestId : undefined;
    console.error(JSON.stringify({ event, stripe_request_id: requestId }));
}

export async function createCheckoutSession(request: Request, env: ServerEnv) {
    if (!stripeCheckoutConfigured(env)) return json({ error: 'Checkout unavailable' }, 404);
    const url = new URL(request.url);
    if (request.headers.get('Origin') !== url.origin) return json({ error: 'Origin is not allowed' }, 403);
    const { order_id } = await readJson(request);
    const token = request.headers.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (typeof order_id !== 'string' || !UUID.test(order_id) || !token) return json({ error: 'Order not found' }, 404);
    const order = await env.DB.prepare(`SELECT price_cents, shipping_cents, status, stripe_session_id, stripe_expires_at FROM shop_orders
        WHERE request_id = ? AND receipt_hash = ? AND environment = ? AND payment_method = 'stripe'`)
        .bind(order_id, await hashToken(token), env.ENVIRONMENT).first<PendingOrder & { status: string }>();
    if (!order) return json({ error: 'Order not found' }, 404);
    if (order.status === 'paid' || order.status === 'shipped') {
        return json({ error: 'Payment already confirmed', code: 'PAYMENT_PENDING' }, 409);
    }
    if (order.status !== 'awaiting_payment' || order.stripe_expires_at <= Date.now() / 1000) {
        return json({ error: 'Payment reservation expired', code: 'PAYMENT_EXPIRED' }, 409);
    }

    try {
        const stripe = stripeClient(env);
        const previousId = order.stripe_session_id;
        const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{ quantity: 1, price_data: {
            currency: 'czk', product_data: { name: 'DigiShot camera' }, unit_amount: order.price_cents,
        } }];
        if (order.shipping_cents > 0) lineItems.push({ quantity: 1, price_data: {
            currency: 'czk', product_data: { name: 'Shipping' }, unit_amount: order.shipping_cents,
        } });
        const session = previousId ? await stripe.checkout.sessions.retrieve(previousId) : await stripe.checkout.sessions.create({
            mode: 'payment', ui_mode: 'form', integration_identifier: 'embedded_web_mtzspqva',
            automatic_tax: { enabled: false }, adaptive_pricing: { enabled: false },
            allowed_payment_method_types: ['card'], line_items: lineItems,
            client_reference_id: order_id, return_url: `${url.origin}/return`,
            // Stripe requires at least 30 minutes from session creation. The Worker
            // expires open sessions at the order deadline, with this as a fallback.
            expires_at: order.stripe_expires_at + STRIPE_HOLD_SECONDS + 60,
        }, { idempotencyKey: `order-checkout:${order_id}` });

        if (!matchesSession(session, env, order_id) || session.amount_total !== order.price_cents + order.shipping_cents) {
            console.error(JSON.stringify({ event: 'stripe_checkout_total_mismatch', stripe_session_id: session.id }));
            return json({ error: 'Stripe price does not match the saved order' }, 409);
        }
        if (session.status === 'complete') return json({ error: 'Payment confirmation pending', code: 'PAYMENT_PENDING' }, 409);
        if (session.status === 'expired') return json({ error: 'Payment reservation expired', code: 'PAYMENT_EXPIRED' }, 409);
        if (session.status !== 'open' || session.payment_status !== 'unpaid' || !session.client_secret) {
            return json({ error: 'Checkout unavailable' }, 409);
        }
        if (!previousId) {
            // Persist before exposing the client secret. Expiry may have cancelled the order during the API call.
            const saved = await env.DB.prepare(`UPDATE shop_orders SET stripe_session_id = ?
                WHERE request_id = ? AND environment = ? AND payment_method = 'stripe' AND status = 'awaiting_payment'
                  AND stripe_expires_at > unixepoch() AND (stripe_session_id IS NULL OR stripe_session_id = ?)`)
                .bind(session.id, order_id, env.ENVIRONMENT, session.id).run();
            if (!saved.meta.changes) return json({ error: 'Order changed. Refresh checkout.' }, 409);
        } else if (order.stripe_expires_at <= Date.now() / 1000) {
            return json({ error: 'Payment reservation expired', code: 'PAYMENT_EXPIRED' }, 409);
        }
        return json({ client_secret: session.client_secret });
    } catch (error) {
        logStripeError('stripe_checkout_unavailable', error);
        return json({ error: 'Checkout temporarily unavailable. Please try again.' }, 503);
    }
}

async function applyPaidSession(env: ServerEnv, session: Stripe.Checkout.Session) {
    const orderId = session.client_reference_id;
    const intent = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
    if (!orderId || !UUID.test(orderId) || session.status !== 'complete' || session.payment_status !== 'paid') return false;
    if (!matchesSession(session, env, orderId) || !intent) {
        console.error(JSON.stringify({ event: 'stripe_paid_session_invalid', stripe_session_id: session.id }));
        return false;
    }

    const result = await env.DB.prepare(`UPDATE shop_orders
        SET status = 'paid', stripe_payment_intent_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE request_id = ? AND environment = ? AND stripe_session_id = ? AND payment_method = 'stripe'
          AND status = 'awaiting_payment' AND price_cents + shipping_cents = ?`)
        .bind(intent, orderId, env.ENVIRONMENT, session.id, session.amount_total).run();
    if (result.meta.changes) return true;
    const previous = await env.DB.prepare(`SELECT stripe_session_id, stripe_payment_intent_id, status,
        price_cents + shipping_cents AS total FROM shop_orders
        WHERE request_id = ? AND environment = ? AND payment_method = 'stripe'`)
        .bind(orderId, env.ENVIRONMENT).first<{ stripe_session_id: string; stripe_payment_intent_id: string | null; status: string; total: number }>();
    if (previous && (previous.stripe_session_id !== session.id || previous.total !== session.amount_total
        || !['paid', 'shipped'].includes(previous.status)
        || (previous.stripe_payment_intent_id && previous.stripe_payment_intent_id !== intent))) {
        console.error(JSON.stringify({ event: 'stripe_paid_order_mismatch', stripe_session_id: session.id }));
    } else if (previous && !previous.stripe_payment_intent_id) {
        await env.DB.prepare(`UPDATE shop_orders SET stripe_payment_intent_id = ?
            WHERE stripe_session_id = ? AND environment = ? AND stripe_payment_intent_id IS NULL`)
            .bind(intent, session.id, env.ENVIRONMENT).run();
    }
    return false;
}

async function cancelUnpaidOrder(env: ServerEnv, orderId: string, sessionId: string | null) {
    await env.DB.prepare(`UPDATE shop_orders SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
        WHERE request_id = ? AND environment = ? AND payment_method = 'stripe'
          AND status = 'awaiting_payment' AND stripe_session_id IS ?`)
        .bind(orderId, env.ENVIRONMENT, sessionId).run();
}

async function closeStripeCheckout(env: ServerEnv, stripe: Stripe, orderId: string, sessionId: string) {
    let session = await stripe.checkout.sessions.retrieve(sessionId);
    if (!matchesSession(session, env, orderId)) {
        console.error(JSON.stringify({ event: 'stripe_order_session_mismatch', stripe_session_id: session.id }));
        return;
    }
    if (session.status === 'open' && session.payment_status === 'unpaid') {
        try {
            session = await stripe.checkout.sessions.expire(sessionId);
        } catch (error) {
            // Checkout can complete or expire while the request to expire it is in flight.
            session = await stripe.checkout.sessions.retrieve(sessionId);
            if (session.status === 'open') throw error;
        }
    }
    if (session.status === 'expired' && session.payment_status === 'unpaid') {
        await cancelUnpaidOrder(env, orderId, sessionId);
        return 'cancelled';
    }
    if (session.status === 'complete' && session.payment_status === 'paid') {
        await applyPaidSession(env, session);
        return 'paid';
    }
    return 'pending';
}

export async function cancelStripeOrder(env: ServerEnv, id: number) {
    const order = await env.DB.prepare(`SELECT request_id, status, stripe_session_id FROM shop_orders
        WHERE id = ? AND environment = ? AND payment_method = 'stripe'`)
        .bind(id, env.ENVIRONMENT).first<{ request_id: string; status: string; stripe_session_id: string | null }>();
    if (order?.status === 'cancelled') return json({ success: true });
    if (order?.status === 'paid') return json({ error: 'Stripe payment completed. Refresh the order to refund it.' }, 409);
    if (order?.status !== 'awaiting_payment' || !order.stripe_session_id) {
        return json({ error: 'Order changed. Refresh before updating.' }, 409);
    }
    if (!stripeServerConfigured(env)) return json({ error: 'Stripe is unavailable' }, 503);
    try {
        const status = await closeStripeCheckout(env, stripeClient(env), order.request_id, order.stripe_session_id);
        if (status === 'cancelled') return json({ success: true });
        if (status === 'paid') return json({ error: 'Stripe payment completed. Refresh the order to refund it.' }, 409);
        if (status === 'pending') return json({ error: 'Stripe payment confirmation is pending. Refresh the order before retrying.' }, 409);
    } catch (error) {
        logStripeError('stripe_cancellation_failed', error);
    }
    return json({ error: 'Stripe cancellation could not be confirmed. Refresh the order before retrying.' }, 503);
}

type RefundOrder = {
    id: number; stripe_payment_intent_id: string; stripe_refund_requested_at: number | null;
    stripe_refund_status: 'pending' | 'succeeded' | 'failed' | null;
    total: number;
};

async function syncRefunds(env: ServerEnv, order: RefundOrder, stripe: Stripe, initiate = false) {
    const intent = order.stripe_payment_intent_id;
    const attempt = order.stripe_refund_requested_at;
    const marker = attempt === null ? null : `digishot-refund:${intent}:${attempt}`;
    const refunds = await stripe.refunds.list({ payment_intent: intent, limit: 100 });
    if (refunds.has_more) throw new Error('Stripe refund history exceeds reconciliation limit');
    let refunded = refunds.data.reduce((total, refund) => total + (refund.status === 'succeeded' ? refund.amount : 0), 0);
    let own = marker ? refunds.data.find(refund => refund.metadata?.digishot_attempt === marker) : undefined;
    if (initiate && marker && !own && refunded < order.total
        && !refunds.data.some(refund => ['pending', 'requires_action'].includes(refund.status ?? ''))) {
        own = await stripe.refunds.create({ payment_intent: intent, metadata: { digishot_attempt: marker } },
            { idempotencyKey: marker });
        if (own.status === 'succeeded') refunded += own.amount;
    }
    const status = refunded >= order.total ? 'succeeded' : own && ['failed', 'canceled'].includes(own.status ?? '')
        ? 'failed' : order.stripe_refund_status;
    await env.DB.prepare(`UPDATE shop_orders SET stripe_refunded_cents = MAX(stripe_refunded_cents, ?),
        stripe_refund_status = CASE WHEN stripe_refund_status = 'succeeded' OR ? = 'succeeded'
            THEN 'succeeded' WHEN stripe_refund_requested_at IS ? THEN ? ELSE stripe_refund_status END,
        stripe_reconcile_after = unixepoch() + 60
        WHERE id = ? AND environment = ? AND stripe_payment_intent_id = ?`)
        .bind(refunded, status, attempt, status, order.id, env.ENVIRONMENT, intent).run();
    return status;
}

export async function refundStripeOrder(env: ServerEnv, id: number, ctx?: ExecutionContext) {
    if (!stripeServerConfigured(env)) return json({ error: 'Stripe is unavailable' }, 503);
    const stripe = stripeClient(env);
    try {
        const order = await env.DB.prepare(`SELECT request_id, stripe_session_id, stripe_payment_intent_id
            FROM shop_orders WHERE id = ? AND environment = ? AND payment_method = 'stripe'
              AND status IN ('paid', 'shipped') AND stripe_disputed = 0`)
            .bind(id, env.ENVIRONMENT).first<{ request_id: string; stripe_session_id: string; stripe_payment_intent_id: string | null }>();
        if (!order?.stripe_session_id) return json({ error: 'This order cannot be refunded here' }, 409);
        if (!order.stripe_payment_intent_id) {
            const session = await stripe.checkout.sessions.retrieve(order.stripe_session_id);
            await applyPaidSession(env, session);
        }
        const pending = await env.DB.prepare(`UPDATE shop_orders SET stripe_refund_status = 'pending',
            stripe_refund_requested_at = CASE WHEN stripe_refund_status = 'pending'
                THEN stripe_refund_requested_at ELSE ? END,
            stripe_reconcile_after = unixepoch() + 60
            WHERE id = ? AND environment = ? AND payment_method = 'stripe' AND status IN ('paid', 'shipped')
              AND stripe_payment_intent_id IS NOT NULL AND stripe_disputed = 0
              AND stripe_refunded_cents < price_cents + shipping_cents
            RETURNING id, stripe_payment_intent_id, stripe_refund_requested_at, stripe_refund_status, price_cents + shipping_cents AS total`)
            .bind(Date.now(), id, env.ENVIRONMENT).first<RefundOrder>();
        if (!pending) return json({ error: 'This order cannot be refunded here' }, 409);
        const status = await syncRefunds(env, pending, stripe, true);
        if (status === 'succeeded' && ctx) {
            ctx.waitUntil(processOrderNotifications(env).catch(() => {
                console.error(JSON.stringify({ event: 'credit_note_email_processor_failed' }));
            }));
        }
        return json({ status });
    } catch (error) {
        logStripeError('stripe_refund_request_failed', error);
        return json({ error: 'Stripe refund could not be confirmed. Refresh the order before retrying.' }, 503);
    }
}

export async function reconcileStripeOrders(env: ServerEnv) {
    // When Stripe is unavailable, still release orders that never exposed a Stripe session.
    const configured = stripeServerConfigured(env);
    const { results } = await env.DB.prepare(`SELECT request_id, price_cents, shipping_cents, stripe_session_id, stripe_expires_at
        FROM shop_orders WHERE environment = ? AND payment_method = 'stripe' AND status = 'awaiting_payment'
          AND stripe_expires_at <= unixepoch() AND stripe_reconcile_after <= unixepoch() AND (? = 1 OR stripe_session_id IS NULL)
        ORDER BY stripe_expires_at, id LIMIT 30`).bind(env.ENVIRONMENT, Number(configured)).all<PendingOrder>();
    const stripe = configured ? stripeClient(env) : undefined;
    for (const order of results) {
        try {
            if (!order.stripe_session_id) {
                await cancelUnpaidOrder(env, order.request_id, null);
                continue;
            }
            if (!stripe) continue;
            const claimed = await env.DB.prepare(`UPDATE shop_orders SET stripe_reconcile_after = unixepoch() + 300
                WHERE request_id = ? AND environment = ? AND status = 'awaiting_payment' AND stripe_reconcile_after <= unixepoch()`)
                .bind(order.request_id, env.ENVIRONMENT).run();
            if (!claimed.meta.changes) continue;
            await closeStripeCheckout(env, stripe, order.request_id, order.stripe_session_id);
        } catch (error) {
            logStripeError('stripe_order_reconciliation_failed', error);
        }
    }
    if (!stripe) return;
    const refunds = await env.DB.prepare(`SELECT id, stripe_payment_intent_id, stripe_refund_status,
        stripe_refund_requested_at, price_cents + shipping_cents AS total FROM shop_orders
        WHERE environment = ? AND stripe_refund_status = 'pending' AND stripe_disputed = 0
          AND stripe_reconcile_after <= unixepoch() ORDER BY stripe_reconcile_after, id LIMIT 15`)
        .bind(env.ENVIRONMENT).all<RefundOrder>();
    for (const order of refunds.results) {
        try {
            const claimed = await env.DB.prepare(`UPDATE shop_orders SET stripe_reconcile_after = unixepoch() + 300
                WHERE id = ? AND environment = ? AND stripe_refund_status = 'pending' AND stripe_reconcile_after <= unixepoch()`)
                .bind(order.id, env.ENVIRONMENT).run();
            if (!claimed.meta.changes) continue;
            await syncRefunds(env, order, stripe);
        } catch (error) {
            logStripeError('stripe_refund_reconciliation_failed', error);
        }
    }
}

export async function handleStripeWebhook(request: Request, env: ServerEnv, ctx?: ExecutionContext) {
    if (!hasApprovedRequestHost(request, env) || !stripeServerConfigured(env)) return json({ error: 'Not found' }, 404);
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    const signature = request.headers.get('Stripe-Signature');
    if (!signature) return json({ error: 'Invalid signature' }, 400);
    let event: Stripe.Event;
    try {
        event = await stripeClient(env).webhooks.constructEventAsync(await readBodyBytes(request, 128 * 1024),
            signature, env.STRIPE_WEBHOOK_SECRET!, undefined, Stripe.createSubtleCryptoProvider());
    } catch {
        return json({ error: 'Invalid webhook' }, 400);
    }
    if (event.livemode !== (env.ENVIRONMENT === 'production')) return json({ received: true });
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
        if (await applyPaidSession(env, event.data.object) && ctx) {
            ctx.waitUntil(processOrderNotifications(env).catch(() => {
                console.error(JSON.stringify({ event: 'order_status_email_processor_failed' }));
            }));
            ctx.waitUntil(processPacketaShipments(env).catch(() => {
                console.error(JSON.stringify({ event: 'packeta_webhook_processor_failed' }));
            }));
        }
    } else if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
        const session = event.data.object;
        const orderId = session.client_reference_id;
        if (orderId && matchesSession(session, env, orderId) && session.payment_status === 'unpaid'
            && (session.status === 'expired' || (session.status === 'complete' && event.type === 'checkout.session.async_payment_failed'))) {
            await cancelUnpaidOrder(env, orderId, session.id);
        }
    } else if (event.type === 'refund.created' || event.type === 'refund.updated' || event.type === 'refund.failed') {
        const intent = event.data.object.payment_intent;
        if (typeof intent === 'string') {
            const order = await env.DB.prepare(`SELECT id, stripe_payment_intent_id, stripe_refund_status,
                stripe_refund_requested_at, price_cents + shipping_cents AS total FROM shop_orders
                WHERE environment = ? AND stripe_payment_intent_id = ?`).bind(env.ENVIRONMENT, intent).first<RefundOrder>();
            if (order) {
                const status = await syncRefunds(env, order, stripeClient(env));
                if (status === 'succeeded' && ctx) {
                    ctx.waitUntil(processOrderNotifications(env).catch(() => {
                        console.error(JSON.stringify({ event: 'credit_note_email_processor_failed' }));
                    }));
                }
            }
        }
    } else if (event.type === 'charge.dispute.created') {
        const intent = event.data.object.payment_intent;
        if (typeof intent === 'string') await env.DB.prepare(`UPDATE shop_orders SET stripe_disputed = 1
            WHERE environment = ? AND stripe_payment_intent_id = ?`).bind(env.ENVIRONMENT, intent).run();
    }
    return json({ received: true });
}
