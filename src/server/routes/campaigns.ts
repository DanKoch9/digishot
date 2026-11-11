import type { ServerEnv } from '../env.ts';
import { timingSafeEqual } from 'node:crypto';
import { hasApprovedRequestHost } from '../lib/security.ts';

interface Campaign {
    id: string; subject: string; html: string; text: string;
    status: string; segment_id: string | null; broadcast_id: string | null;
    cursor: number; eligible: number; skipped: number;
}

const MAX_BODY = 220_000;
const UNSUBSCRIBE = '{{{RESEND_UNSUBSCRIBE_URL}}}';
const FROM = 'DigiShot <jan.michalek@trydigishot.com>';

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

/** No automatic retries of a send with an ambiguous outcome. */
export async function handleCampaignRequest(request: Request, env: ServerEnv): Promise<Response> {
    if (!env.EMAIL_ADMIN_TOKEN || !env.RESEND_API_KEY) return json({ error: 'Email admin is not configured' }, 503);
    if (!hasApprovedRequestHost(request, env)) return json({ error: 'Host is not allowed' }, 403);
    if (!await authorized(request, env.EMAIL_ADMIN_TOKEN)) return json({ error: 'Unauthorized' }, 401);
    if (request.method === 'POST' && request.headers.get('Origin') !== new URL(request.url).origin) {
        return json({ error: 'Same-origin request required' }, 403);
    }
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    // Requests in one preparation step are spaced below the default Resend rate.
    const provider = async (path: string, body?: unknown, allowMissing = false): Promise<Record<string, unknown> | null> => {
        const response = await fetch(`https://api.resend.com${path}`, {
            method: body === undefined ? 'GET' : 'POST',
            headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(15_000),
        });
        await new Promise(resolve => setTimeout(resolve, 650));
        if (response.status === 404 && allowMissing) { await response.body?.cancel(); return null; }
        if (!response.ok) { await response.body?.cancel(); throw new Error('PROVIDER_REJECTED'); }
        const value = await response.json() as Record<string, unknown>;
        return value;
    };
    try {
        if (path === '/api/admin/emails' && request.method === 'GET') {
            const campaigns = await env.DB.prepare(`SELECT id, subject, status, cursor, eligible, skipped,
                broadcast_id, created_at, (SELECT COUNT(*) FROM email_campaign_recipients r
                WHERE r.campaign_id = c.id) AS total FROM email_campaigns c ORDER BY created_at DESC, rowid DESC LIMIT 20`).all();
            const audience = await env.DB.prepare('SELECT COUNT(*) AS total FROM waitlist_signups').first();
            return json({ campaigns: campaigns.results, audience });
        }
        if (path === '/api/admin/emails' && request.method === 'POST') {
            const body = await readBody(request);
            const message = content(body);
            if (!message || typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id)) {
                return json({ error: 'Provide a campaign UUID, subject, HTML and plain text' }, 400);
            }
            // Retry of the same UUID cannot create a second campaign or change its content/audience.
            await env.DB.batch([
                env.DB.prepare('INSERT OR IGNORE INTO email_campaigns (id, subject, html, text) VALUES (?, ?, ?, ?)')
                    .bind(body.id, message.subject, message.html, message.text),
                env.DB.prepare(`INSERT OR IGNORE INTO email_campaign_recipients (campaign_id, signup_id, email)
                    SELECT ?, id, email FROM waitlist_signups WHERE changes() > 0`).bind(body.id),
            ]);
            return json({ id: body.id }, 201);
        }
        if (path === '/api/admin/emails/test' && request.method === 'POST') {
            const body = await readBody(request);
            const message = content(body);
            if (!message || typeof body.to !== 'string' || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(body.to) || body.to.length > 254) {
                return json({ error: 'Provide valid content and one test address' }, 400);
            }
            await provider('/emails', {
                from: FROM, to: [body.to], subject: `[TEST] ${message.subject}`,
                html: message.html.replaceAll(UNSUBSCRIBE, '#test-unsubscribe'),
                text: message.text.replaceAll(UNSUBSCRIBE, '(test email only)'),
            });
            return json({ status: 'test submitted' });
        }
        const match = path.match(/^\/api\/admin\/emails\/([0-9a-f-]{36})\/(prepare|send)$/i);
        if (!match || request.method !== 'POST') return json({ error: 'Route not found' }, 404);
        const [, id, action] = match;
        if (action === 'send') {
            const body = await readBody(request);
            if (body.confirm !== 'SEND') return json({ error: 'Explicit send confirmation required' }, 400);
            if (env.ENVIRONMENT !== 'production') return json({ error: 'Bulk sending is production-only' }, 403);
            const campaign = await env.DB.prepare(`UPDATE email_campaigns SET status = 'sending'
                WHERE id = ? AND status = 'ready' AND eligible > 0 AND broadcast_id IS NOT NULL RETURNING *`)
                .bind(id).first<Campaign>();
            if (!campaign) return json({ error: 'Campaign is not ready or has already been submitted' }, 409);
            try {
                const accepted = await provider(`/broadcasts/${encodeURIComponent(campaign.broadcast_id!)}/send`, {});
                if (accepted?.id !== campaign.broadcast_id) throw new Error('INVALID_SEND_RESULT');
                await env.DB.prepare("UPDATE email_campaigns SET status = 'submitted' WHERE id = ?").bind(id).run();
                return json({ status: 'submitted' });
            } catch {
                await env.DB.prepare("UPDATE email_campaigns SET status = 'uncertain' WHERE id = ?").bind(id).run();
                return json({ error: 'Check this broadcast in Resend before any further action', status: 'uncertain' }, 502);
            }
        }
        const token = crypto.randomUUID();
        const campaign = await env.DB.prepare(`UPDATE email_campaigns SET lock_token = ?, locked_until = ?
            WHERE id = ? AND status = 'preparing' AND locked_until < ? RETURNING *`)
            .bind(token, Date.now() + 180_000, id, Date.now()).first<Campaign>();
        if (!campaign) return json({ error: 'Campaign is busy or preparation is complete' }, 409);
        try {
            if (!campaign.segment_id) {
                const segment = await provider('/segments', { name: `DigiShot ${id}` });
                if (typeof segment?.id !== 'string') throw new Error('INVALID_SEGMENT');
                campaign.segment_id = segment.id;
                await env.DB.prepare('UPDATE email_campaigns SET segment_id = ? WHERE id = ? AND lock_token = ?')
                    .bind(segment.id, id, token).run();
            }
            const recipients = await env.DB.prepare(`SELECT signup_id, email FROM email_campaign_recipients
                WHERE campaign_id = ? AND signup_id > ? ORDER BY signup_id LIMIT 3`)
                .bind(id, campaign.cursor).all<{ signup_id: number; email: string }>();
            for (const recipient of recipients.results) {
                let contact = await provider(`/contacts/${encodeURIComponent(recipient.email)}`, undefined, true);
                if (!contact) contact = await provider('/contacts', { email: recipient.email });
                if (typeof contact?.id !== 'string') throw new Error('INVALID_CONTACT');
                // Never update subscription state: an existing opt-out stays opted out.
                if (contact.unsubscribed !== true) {
                    await provider(`/contacts/${encodeURIComponent(contact.id)}/segments/${encodeURIComponent(campaign.segment_id)}`, {});
                    campaign.eligible++;
                } else campaign.skipped++;
                campaign.cursor = recipient.signup_id;
                await env.DB.prepare(`UPDATE email_campaigns SET cursor = ?, eligible = ?, skipped = ?
                    WHERE id = ? AND lock_token = ?`).bind(campaign.cursor, campaign.eligible, campaign.skipped, id, token).run();
            }
            if (!recipients.results.length) {
                if (campaign.eligible === 0) return json({ error: 'No subscribed recipients in this audience' }, 409);
                const broadcast = await provider('/broadcasts', {
                    segment_id: campaign.segment_id, from: FROM, subject: campaign.subject,
                    html: campaign.html, text: campaign.text, name: `DigiShot ${id}`,
                });
                if (typeof broadcast?.id !== 'string') throw new Error('INVALID_BROADCAST');
                await env.DB.prepare(`UPDATE email_campaigns SET broadcast_id = ?, status = 'ready'
                    WHERE id = ? AND lock_token = ?`).bind(broadcast.id, id, token).run();
                return json({ status: 'ready' });
            }
            return json({ status: 'preparing' });
        } finally {
            await env.DB.prepare('UPDATE email_campaigns SET lock_token = NULL, locked_until = 0 WHERE id = ? AND lock_token = ?')
                .bind(id, token).run();
        }
    } catch (error) {
        if (error instanceof SyntaxError || (error instanceof Error && ['JSON required', 'Body required', 'Body too large', 'Object required'].includes(error.message))) {
            return json({ error: 'Invalid or oversized JSON request' }, 400);
        }
        console.error(JSON.stringify({ event: 'email_campaign_error' }));
        return json({ error: 'Operation failed. Check configuration/migrations and Resend, then resume preparation. Never retry an uncertain send.' }, 502);
    }
}
