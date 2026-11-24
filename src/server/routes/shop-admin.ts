import { timingSafeEqual } from 'node:crypto';
import type { ServerEnv } from '../env.ts';
import { hasAdminRequestHost } from '../lib/admin.ts';
import { getShopSettings, hashToken, json, orderNumber, readJson, validateSettings, type ShopOrder } from '../lib/shop.ts';
import { processOrderNotifications } from '../lib/order-notifications.ts';

type AdminOrder = Pick<ShopOrder, 'id' | 'variant' | 'status' | 'name' | 'email' | 'phone' | 'street' | 'city'
    | 'postal_code' | 'note' | 'price_cents' | 'shipping_cents' | 'variable_symbol' | 'due_date' | 'created_at'>
    & { notification_status: string; notification_error: string | null };

export async function handleShopAdmin(request: Request, env: ServerEnv, ctx?: ExecutionContext): Promise<Response> {
    if (!hasAdminRequestHost(request, env)) return json({ error: 'Host is not allowed' }, 403);
    if (!env.EMAIL_ADMIN_TOKEN) return json({ error: 'Admin is not configured' }, 503);
    const token = request.headers.get('Authorization')?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token) return json({ error: 'Unauthorized' }, 401);
    const [supplied, secret] = await Promise.all([hashToken(token), hashToken(env.EMAIL_ADMIN_TOKEN)]);
    if (!timingSafeEqual(new TextEncoder().encode(supplied), new TextEncoder().encode(secret))) return json({ error: 'Unauthorized' }, 401);
    if (request.method !== 'GET' && request.headers.get('Origin') !== new URL(request.url).origin) return json({ error: 'Same-origin request required' }, 403);
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    try {
        if (path === '/api/admin/shop/process-emails' && request.method === 'POST') {
            return json({ success: true, emails: await processOrderNotifications(env) });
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
            const cancelled = url.searchParams.get('status') === 'cancelled';
            // Keep receipt credentials, request IDs and unrelated future columns out of the dashboard response.
            const orders = await env.DB.prepare(`SELECT o.id, o.variant, o.status, o.name, o.email, o.phone,
                o.street, o.city, o.postal_code, o.note, o.price_cents, o.shipping_cents,
                o.variable_symbol, o.due_date, o.created_at,
                n.status AS notification_status, n.error_code AS notification_error
                FROM shop_orders o JOIN shop_order_notifications n ON n.order_id = o.id
                WHERE o.environment = ? AND o.id < ? AND o.status ${cancelled ? '=' : '!='} 'cancelled'
                ORDER BY o.id DESC LIMIT 50`)
                .bind(env.ENVIRONMENT, before > 0 && Number.isSafeInteger(before) ? before : 10000000).all<AdminOrder>();
            const notifications = orders.results.length ? await env.DB.prepare(`SELECT order_id, step, status, error_code
                FROM shop_customer_notifications WHERE order_id IN (${orders.results.map(() => '?').join(',')}) ORDER BY id`)
                .bind(...orders.results.map(order => order.id)).all<{ order_id: number; step: string; status: string; error_code: string | null }>() : { results: [] };
            return json({ orders: orders.results.map(order => ({
                ...order, payment: { number: orderNumber(order), total_cents: order.price_cents + order.shipping_cents },
                customer_emails: notifications.results.filter(job => job.order_id === order.id),
            })), next_before: orders.results.length === 50 ? orders.results.at(-1)!.id : null });
        }
        const match = path.match(/^\/api\/admin\/shop\/orders\/(\d+)\/(status|retry-email)$/);
        if (match && request.method === 'POST') {
            const body = await readJson(request);
            const id = Number(match[1]);
            if (match[2] === 'status') {
                const transitions: Record<string, string[]> = {
                    awaiting_payment: ['paid', 'cancelled'], paid: ['shipped', 'cancelled'], shipped: [], cancelled: [],
                };
                if (typeof body.previous !== 'string' || typeof body.status !== 'string'
                    || !transitions[body.previous]?.includes(body.status)) return json({ error: 'Invalid status transition' }, 400);
                const result = await env.DB.prepare(`UPDATE shop_orders SET status = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ? AND status = ? AND environment = ? RETURNING id`)
                    .bind(body.status, id, body.previous, env.ENVIRONMENT).first();
                if (!result) return json({ error: 'Order changed. Refresh before updating.' }, 409);
                if (ctx) ctx.waitUntil(processOrderNotifications(env).catch(() => {
                    console.error(JSON.stringify({ event: 'order_status_email_processor_failed' }));
                }));
                return json({ success: true });
            }
            if (body.confirm !== 'RETRY') return json({ error: 'Confirm the retry after checking email delivery. It may duplicate an uncertain email.' }, 400);
            if (body.step !== undefined && (typeof body.step !== 'string' || !['awaiting_payment', 'paid', 'shipped'].includes(body.step))) return json({ error: 'Invalid email step' }, 400);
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
