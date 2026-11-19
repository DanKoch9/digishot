import type { ServerEnv } from '../env.ts';
import { ORDER_NOTIFICATION_TO, ORDER_NOTIFICATION_CC, orderNumber, paymentDetails, type ShopOrder } from './shop.ts';

interface Notification { order_id: number; attempts: number; claim_token: string }

function message(order: ShopOrder) {
    const pay = paymentDetails(order);
    const test = order.environment !== 'production' ? '[TEST] ' : '';
    const text = [
        `${test}New DigiShot order ${orderNumber(order)}`, `Status: Awaiting payment`,
        `Camera: ${order.variant} (1 piece)`, `Camera: ${(order.price_cents / 100).toFixed(2)} CZK`,
        `Shipping: ${(order.shipping_cents / 100).toFixed(2)} CZK`, `Total: ${(pay.total_cents / 100).toFixed(2)} CZK`,
        `Variable symbol: ${order.variable_symbol}`, `IBAN: ${order.iban}`, `Due: ${order.due_date}`, '',
        order.name, order.email, order.phone, order.street, `${order.postal_code} ${order.city}`, 'Czech Republic',
        '', `Note: ${order.note || '—'}`, `Created: ${order.created_at} UTC`,
    ].join('\n');
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return { from: { email: ORDER_NOTIFICATION_TO, name: 'DigiShot' }, to: ORDER_NOTIFICATION_TO,
        cc: [...ORDER_NOTIFICATION_CC],
        replyTo: ORDER_NOTIFICATION_TO,
        subject: `${test}DigiShot order ${orderNumber(order)} — ${order.variant}`, text,
        html: `<div style="font:15px/1.6 Arial,sans-serif;white-space:pre-wrap">${escaped}</div>` };
}

/** Atomic leases prevent concurrent request/cron sends. Ambiguous outcomes need human review. */
export async function processOrderNotifications(env: ServerEnv): Promise<void> {
    if (!env.EMAIL || env.ORDER_SENDING_ENABLED !== 'true' || !['preview', 'production'].includes(env.ENVIRONMENT)) return;
    await env.DB.prepare(`UPDATE shop_order_notifications SET status = 'uncertain', error_code = 'CLAIM_EXPIRED'
        WHERE status = 'sending' AND claimed_at < ?`).bind(Date.now() - 10 * 60_000).run();
    for (let i = 0; i < 10; i++) {
        const claim = crypto.randomUUID();
        const job = await env.DB.prepare(`UPDATE shop_order_notifications
            SET status = 'sending', claim_token = ?, claimed_at = ?, attempts = attempts + 1
            WHERE order_id = (SELECT order_id FROM shop_order_notifications
                WHERE status = 'pending' AND next_attempt_at <= ? AND attempts < 5 ORDER BY order_id LIMIT 1)
            AND status = 'pending' RETURNING order_id, attempts, claim_token`)
            .bind(claim, Date.now(), Date.now()).first<Notification>();
        if (!job) return;
        const order = await env.DB.prepare('SELECT * FROM shop_orders WHERE id = ?').bind(job.order_id).first<ShopOrder>();
        if (!order) continue;
        // Prevent accidental use of a production database by a preview processor.
        if (order.environment !== env.ENVIRONMENT) {
            await env.DB.prepare(`UPDATE shop_order_notifications SET status = 'failed', error_code = 'ENVIRONMENT_MISMATCH'
                WHERE order_id = ? AND claim_token = ?`).bind(job.order_id, claim).run();
            continue;
        }
        let accepted = false;
        try {
            const result = await env.EMAIL.send(message(order));
            if (!result?.messageId) throw new Error('SEND_OUTCOME_UNCERTAIN');
            accepted = true;
            await env.DB.prepare(`UPDATE shop_order_notifications SET status = 'sent', provider_message_id = ?, error_code = NULL
                WHERE order_id = ? AND claim_token = ? AND status IN ('sending', 'uncertain')`)
                .bind(result.messageId, job.order_id, claim).run();
        } catch (error) {
            const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
            const retry = !accepted && ['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED'].includes(code);
            const permanent = !accepted && ['E_RECIPIENT_NOT_ALLOWED', 'E_RECIPIENT_SUPPRESSED', 'E_SENDER_NOT_VERIFIED',
                'E_SENDER_DOMAIN_NOT_CONFIGURED', 'E_SENDER_DOMAIN_NOT_AVAILABLE', 'E_RECIPIENT_PLAN_RESTRICTED'].includes(code);
            await env.DB.prepare(`UPDATE shop_order_notifications SET status = ?, next_attempt_at = ?, error_code = ?
                WHERE order_id = ? AND claim_token = ? AND status = 'sending'`)
                .bind(retry && job.attempts < 5 ? 'pending' : retry || permanent ? 'failed' : 'uncertain',
                    Date.now() + (code === 'E_DAILY_LIMIT_EXCEEDED' ? 86400000 : 60000),
                    retry || permanent ? code : 'SEND_OUTCOME_UNCERTAIN', job.order_id, claim).run();
        }
    }
}
