import type { ServerEnv } from '../env.ts';
import { ORDER_NOTIFICATION_TO, ORDER_NOTIFICATION_CC, orderNumber, paymentDetails, type ShopOrder } from './shop.ts';
import { customerDocumentMessage, customerOrderMessage } from './order-email-template.ts';

interface Notification { id: number; order_id: number; step: string; attempts: number; claim_token: string }

interface ProcessingResult {
    enabled: boolean; attempted: number; accepted: number; skipped: number;
    pending: number; sending: number; failed: number; uncertain: number;
}

function message(order: ShopOrder) {
    const pay = paymentDetails(order);
    const test = order.environment !== 'production' ? '[TEST] ' : '';
    const text = [
        `${test}New DigiShot order ${orderNumber(order)}`, `Status: ${order.status.replaceAll('_', ' ')}`,
        `Camera: ${order.variant} (1 piece)`, `Camera: ${(order.price_cents / 100).toFixed(2)} CZK`,
        `Shipping: ${(order.shipping_cents / 100).toFixed(2)} CZK`, `Total: ${(pay.total_cents / 100).toFixed(2)} CZK`,
        ...(order.payment_method === 'stripe' ? ['Stripe payment']
            : order.payment_method === 'cod' ? ['Cash on delivery via Packeta']
            : [`Variable symbol: ${order.variable_symbol}`, `IBAN: ${order.iban}`, `Due: ${order.due_date}`]), '',
        order.name, order.email, order.phone,
        ...(order.packeta_point_id ? [`Packeta: ${order.packeta_point_name} (ID ${order.packeta_point_id})`] : []),
        order.street, `${order.postal_code} ${order.city}`, order.country === 'SK' ? 'Slovakia' : 'Czech Republic',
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
export async function processOrderNotifications(env: ServerEnv): Promise<ProcessingResult> {
    const result: ProcessingResult = {
        enabled: !!env.EMAIL && env.ORDER_SENDING_ENABLED === 'true' && ['preview', 'production'].includes(env.ENVIRONMENT),
        attempted: 0, accepted: 0, skipped: 0, pending: 0, sending: 0, failed: 0, uncertain: 0,
    };
    if (result.enabled) {
        await processQueue(env, false, result);
        await processQueue(env, true, result);
    }
    const counts = await env.DB.prepare(`SELECT status, COUNT(*) AS count FROM (
        SELECT n.status FROM shop_order_notifications n JOIN shop_orders o ON o.id = n.order_id WHERE o.environment = ?
        UNION ALL
        SELECT n.status FROM shop_customer_notifications n JOIN shop_orders o ON o.id = n.order_id WHERE o.environment = ?
    ) GROUP BY status`).bind(env.ENVIRONMENT, env.ENVIRONMENT).all<{ status: string; count: number }>();
    for (const row of counts.results) {
        if (row.status === 'pending' || row.status === 'sending' || row.status === 'failed' || row.status === 'uncertain') result[row.status] = row.count;
    }
    return result;
}

async function processQueue(env: ServerEnv, customer: boolean, result: ProcessingResult): Promise<void> {
    // These identifiers are fixed here, never supplied by a request.
    const table = customer ? 'shop_customer_notifications' : 'shop_order_notifications';
    const key = customer ? 'id' : 'order_id';
    await env.DB.prepare(`UPDATE ${table} SET status = 'uncertain', error_code = 'CLAIM_EXPIRED'
        WHERE status = 'sending' AND claimed_at < ?
        AND order_id IN (SELECT id FROM shop_orders WHERE environment = ?)`)
        .bind(Date.now() - 10 * 60_000, env.ENVIRONMENT).run();
    for (let i = 0; i < 10; i++) {
        const claim = crypto.randomUUID();
        const job = await env.DB.prepare(`UPDATE ${table}
            SET status = 'sending', claim_token = ?, claimed_at = ?, attempts = attempts + 1
            WHERE ${key} = (SELECT ${key} FROM ${table}
                WHERE status = 'pending' AND next_attempt_at <= ? AND attempts < 5
                AND order_id IN (SELECT id FROM shop_orders WHERE environment = ?)
                ORDER BY ${key} LIMIT 1)
            AND status = 'pending' RETURNING ${key} AS id, order_id, ${customer ? 'step' : "'owner' AS step"}, attempts, claim_token`)
            .bind(claim, Date.now(), Date.now(), env.ENVIRONMENT).first<Notification>();
        if (!job) return;
        const order = await env.DB.prepare('SELECT * FROM shop_orders WHERE id = ?').bind(job.order_id).first<ShopOrder>();
        if (!order) continue;
        // Prevent accidental use of a production database by a preview processor.
        if (order.environment !== env.ENVIRONMENT) {
            await env.DB.prepare(`UPDATE ${table} SET status = 'failed', error_code = 'ENVIRONMENT_MISMATCH'
                WHERE ${key} = ? AND claim_token = ?`).bind(job.id, claim).run();
            continue;
        }
        // Never ask for payment after it was received, including delayed/manual retries.
        const documentKind = job.step === 'invoice' || job.step === 'credit_note' || job.step === 'proof' ? job.step : null;
        if (customer && order.status !== job.step && job.step !== 'paid' && !documentKind) {
            await env.DB.prepare(`UPDATE ${table} SET status = 'skipped', error_code = 'STATUS_SUPERSEDED'
                WHERE ${key} = ? AND claim_token = ?`).bind(job.id, claim).run();
            result.skipped++;
            continue;
        }
        let sending = false;
        let accepted = false;
        try {
            result.attempted++;
            const email = !customer ? message(order) : documentKind
                ? await customerDocumentMessage(env, order, documentKind)
                : await customerOrderMessage(env, order, job.step);
            sending = true;
            const delivery = await env.EMAIL!.send(email);
            if (!delivery?.messageId) throw new Error('SEND_OUTCOME_UNCERTAIN');
            accepted = true;
            result.accepted++;
            await env.DB.prepare(`UPDATE ${table} SET status = 'sent', provider_message_id = ?, error_code = NULL
                WHERE ${key} = ? AND claim_token = ? AND status IN ('sending', 'uncertain')`)
                .bind(delivery.messageId, job.id, claim).run();
        } catch (error) {
            const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
            const retry = !sending || !accepted && ['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED'].includes(code);
            const permanent = !accepted && ['E_VALIDATION_ERROR', 'E_RECIPIENT_NOT_ALLOWED', 'E_RECIPIENT_SUPPRESSED', 'E_SENDER_NOT_VERIFIED',
                'E_SENDER_DOMAIN_NOT_CONFIGURED', 'E_SENDER_DOMAIN_NOT_AVAILABLE', 'E_RECIPIENT_PLAN_RESTRICTED'].includes(code);
            await env.DB.prepare(`UPDATE ${table} SET status = ?, next_attempt_at = ?, error_code = ?
                WHERE ${key} = ? AND claim_token = ? AND status = 'sending'`)
                .bind(retry && job.attempts < 5 ? 'pending' : retry || permanent ? 'failed' : 'uncertain',
                    Date.now() + (code === 'E_DAILY_LIMIT_EXCEEDED' ? 86400000 : 60000),
                    !sending ? 'DOCUMENT_PREPARATION_FAILED' : retry || permanent ? code : 'SEND_OUTCOME_UNCERTAIN', job.id, claim).run();
        }
    }
}
