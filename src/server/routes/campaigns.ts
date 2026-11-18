import type { ServerEnv } from '../env.ts';
import { timingSafeEqual } from 'node:crypto';
import { hasAdminRequestHost } from '../lib/admin.ts';
import { campaignMessage, UNSUBSCRIBE_PLACEHOLDER } from '../lib/campaign-delivery.ts';

const MAX_BODY = 220_000;
const UNSUBSCRIBE = UNSUBSCRIBE_PLACEHOLDER;

function json(value: unknown, status = 200): Response {
    return Response.json(value, { status, headers: {
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
    } });
}

async function authorized(request: Request, secret: string): Promise<boolean> {
    const supplied = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
    const hash = (value: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    const [a, b] = await Promise.all([hash(supplied), hash(secret)]);
    return timingSafeEqual(new Uint8Array(a), new Uint8Array(b));
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
    if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new Error('JSON required');
    const reader = request.body?.getReader();
    if (!reader) throw new Error('Body required');
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_BODY) { await reader.cancel(); throw new Error('Body too large'); }
        chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Object required');
    return value as Record<string, unknown>;
}

function content(body: Record<string, unknown>) {
    const { subject, html, text } = body;
    if (typeof subject !== 'string' || !subject.trim() || subject.length > 200 || /[\r\n]/.test(subject)
        || typeof html !== 'string' || !html.trim() || html.length > 150_000
        || typeof text !== 'string' || !text.trim() || text.length > 30_000) return null;
    // Keep the footer outside a complete document's closing body tag.
    const footer = `<p style="font:12px Arial;color:#666"><a href="${UNSUBSCRIBE}">Unsubscribe from DigiShot emails</a></p>`;
    const withFooter = html.includes(UNSUBSCRIBE) ? html
        : /<\/body\s*>/i.test(html) ? html.replace(/<\/body\s*>/i, `${footer}</body>`) : html + footer;
    return { subject: subject.trim(), html: withFooter,
        text: text.includes(UNSUBSCRIBE) ? text : `${text}\n\nUnsubscribe: ${UNSUBSCRIBE}` };
}

/** Campaign launch only queues recipients; the existing cron handles delivery. */
export async function handleCampaignRequest(request: Request, env: ServerEnv): Promise<Response> {
    if (!hasAdminRequestHost(request, env)) return json({ error: 'Host is not allowed' }, 403);
    if (!env.EMAIL_ADMIN_TOKEN) return json({ error: 'Email admin is not configured' }, 503);
    if (!await authorized(request, env.EMAIL_ADMIN_TOKEN)) return json({ error: 'Unauthorized' }, 401);
    if (request.method === 'POST' && request.headers.get('Origin') !== new URL(request.url).origin) {
        return json({ error: 'Same-origin request required' }, 403);
    }
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    try {
        if (path === '/api/admin/emails' && request.method === 'GET') {
            const campaigns = await env.DB.prepare(`SELECT id, subject, status, eligible, skipped, created_at,
                (SELECT COUNT(*) FROM email_campaign_recipients r WHERE r.campaign_id = c.id) AS total,
                (SELECT COUNT(*) FROM email_campaign_deliveries d WHERE d.campaign_id = c.id AND d.status = 'sent') AS sent,
                (SELECT COUNT(*) FROM email_campaign_deliveries d WHERE d.campaign_id = c.id AND d.status = 'failed') AS failed,
                (SELECT COUNT(*) FROM email_campaign_deliveries d WHERE d.campaign_id = c.id AND d.status = 'uncertain') AS uncertain,
                (SELECT COUNT(*) FROM email_campaign_deliveries d WHERE d.campaign_id = c.id AND d.status = 'skipped') AS deliverySkipped
                FROM email_campaigns c ORDER BY created_at DESC, rowid DESC LIMIT 20`).all();
            const audience = await env.DB.prepare('SELECT COUNT(*) AS total FROM waitlist_signups').first();
            return json({ campaigns: campaigns.results, audience, provider: 'cloudflare',
                environment: env.ENVIRONMENT,
                sendingAvailable: env.ENVIRONMENT === 'production' && !!env.EMAIL,
                testAvailable: !!env.EMAIL });
        }
        if (path === '/api/admin/emails' && request.method === 'POST') {
            const body = await readBody(request);
            const message = content(body);
            if (!message || typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id)) {
                return json({ error: 'Provide a campaign UUID, subject, HTML and plain text' }, 400);
            }
            await env.DB.batch([
                env.DB.prepare('INSERT OR IGNORE INTO email_campaigns (id, subject, html, text) VALUES (?, ?, ?, ?)')
                    .bind(body.id, message.subject, message.html, message.text),
                env.DB.prepare(`INSERT OR IGNORE INTO email_campaign_recipients (campaign_id, signup_id, email)
                    SELECT ?, id, email FROM waitlist_signups WHERE changes() > 0`).bind(body.id),
            ]);
            return json({ id: body.id }, 201);
        }
        if (path === '/api/admin/emails/test' && request.method === 'POST') {
            if (!env.EMAIL) return json({ error: 'Cloudflare email binding is not available' }, 503);
            const body = await readBody(request);
            const message = content(body);
            if (!message || typeof body.to !== 'string' || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(body.to) || body.to.length > 254) {
                return json({ error: 'Provide valid content and one test address' }, 400);
            }
            const accepted = await env.EMAIL.send(campaignMessage(`[TEST] ${message.subject}`, message.html, message.text, body.to, '#test-unsubscribe'));
            if (!accepted?.messageId) return json({ error: 'Test outcome is uncertain. Check Cloudflare before retrying.' }, 502);
            return json({ status: 'test submitted' });
        }
        const match = path.match(/^\/api\/admin\/emails\/([0-9a-f-]{36})\/(prepare|send)$/i);
        if (!match || request.method !== 'POST') return json({ error: 'Route not found' }, 404);
        const [, id, action] = match;
        if (action === 'prepare') {
            const ready = await env.DB.prepare(`UPDATE email_campaigns SET status = 'ready',
                eligible = (SELECT COUNT(*) FROM email_campaign_recipients r WHERE r.campaign_id = email_campaigns.id
                    AND NOT EXISTS (SELECT 1 FROM email_campaign_unsubscribes u WHERE u.email = r.email COLLATE NOCASE)),
                skipped = (SELECT COUNT(*) FROM email_campaign_recipients r WHERE r.campaign_id = email_campaigns.id
                    AND EXISTS (SELECT 1 FROM email_campaign_unsubscribes u WHERE u.email = r.email COLLATE NOCASE))
                WHERE id = ? AND status IN ('preparing', 'ready') AND broadcast_id IS NULL RETURNING id`).bind(id).first();
            return ready ? json({ status: 'ready' }) : json({ error: 'Campaign cannot be prepared' }, 409);
        }
        const body = await readBody(request);
        if (body.confirm !== 'SEND') return json({ error: 'Explicit send confirmation required' }, 400);
        if (env.ENVIRONMENT !== 'production') return json({ error: 'Bulk sending is production-only' }, 403);
        if (!env.EMAIL) return json({ error: 'Cloudflare email binding is not available' }, 503);
        const launch = crypto.randomUUID();
        const result = await env.DB.batch([
            env.DB.prepare(`UPDATE email_campaigns SET status = 'sending', lock_token = ?
                WHERE id = ? AND status = 'ready' AND eligible > 0 AND broadcast_id IS NULL RETURNING id`).bind(launch, id),
            env.DB.prepare(`INSERT OR IGNORE INTO email_campaign_deliveries (campaign_id, signup_id)
                SELECT r.campaign_id, r.signup_id FROM email_campaign_recipients r JOIN email_campaigns c ON c.id = r.campaign_id
                WHERE c.id = ? AND c.status = 'sending' AND c.lock_token = ?`).bind(id, launch),
        ]);
        if (!result[0].results.length) return json({ error: 'Campaign is not ready or has already been queued' }, 409);
        return json({ status: 'sending' }, 202);
    } catch (error) {
        if (error instanceof SyntaxError || (error instanceof Error && ['JSON required', 'Body required', 'Body too large', 'Object required'].includes(error.message))) {
            return json({ error: 'Invalid or oversized JSON request' }, 400);
        }
        console.error(JSON.stringify({ event: 'email_campaign_error' }));
        return json({ error: 'Operation failed. Check Cloudflare and campaign status before retrying.' }, 502);
    }
}
