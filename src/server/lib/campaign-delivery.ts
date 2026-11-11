import type { ServerEnv } from '../env.ts';
import { CONFIRMATION_SENDER, CONFIRMATION_REPLY_TO } from './confirmation-template.ts';

export const UNSUBSCRIBE_PLACEHOLDER = '{{UNSUBSCRIBE_URL}}';

interface Job {
    id: number; campaign_id: string; signup_id: number; attempts: number;
    claim_token: string; unsubscribe_token: string;
}

export function campaignMessage(subject: string, html: string, text: string, to: string, unsubscribeUrl: string) {
    return {
        from: { ...CONFIRMATION_SENDER }, replyTo: CONFIRMATION_REPLY_TO, to, subject,
        html: html.replaceAll(UNSUBSCRIBE_PLACEHOLDER, unsubscribeUrl),
        text: text.replaceAll(UNSUBSCRIBE_PLACEHOLDER, unsubscribeUrl),
        unsubscribeUrl: unsubscribeUrl.startsWith('https://') ? unsubscribeUrl : undefined,
    };
}

export async function finishCampaigns(env: Pick<ServerEnv, 'DB'>): Promise<void> {
    await env.DB.prepare(`UPDATE email_campaigns SET status = CASE WHEN EXISTS (
        SELECT 1 FROM email_campaign_deliveries d WHERE d.campaign_id = email_campaigns.id AND d.status = 'uncertain'
    ) THEN 'uncertain' ELSE 'submitted' END
    WHERE status = 'sending' AND NOT EXISTS (
        SELECT 1 FROM email_campaign_deliveries d WHERE d.campaign_id = email_campaigns.id AND d.status IN ('pending', 'sending')
    )`).run();
}

/** Claim each recipient separately; never retry ambiguous provider acceptance. */
export async function processDueCampaigns(env: ServerEnv): Promise<void> {
    if (env.ENVIRONMENT !== 'production' || !env.EMAIL) return;
    await env.DB.prepare(`UPDATE email_campaign_deliveries SET status = 'uncertain', error_code = 'CLAIM_EXPIRED'
        WHERE status = 'sending' AND claimed_at <= ?`).bind(Date.now() - 10 * 60_000).run();
    const due = await env.DB.prepare(`SELECT d.id FROM email_campaign_deliveries d
        JOIN email_campaigns c ON c.id = d.campaign_id
        WHERE c.status = 'sending' AND d.status = 'pending' AND d.next_attempt_at <= ? AND d.attempts < 5
        ORDER BY d.next_attempt_at, d.id LIMIT 10`).bind(Date.now()).all<{ id: number }>();
    for (const row of due.results) {
        const job = await env.DB.prepare(`UPDATE email_campaign_deliveries
            SET status = 'sending', attempts = attempts + 1, claim_token = ?, claimed_at = ?,
                unsubscribe_token = COALESCE(unsubscribe_token, ?)
            WHERE id = ? AND status = 'pending' AND next_attempt_at <= ? AND attempts < 5 RETURNING *`)
            .bind(crypto.randomUUID(), Date.now(), crypto.randomUUID() + crypto.randomUUID(), row.id, Date.now()).first<Job>();
        if (!job) continue;
        const message = await env.DB.prepare(`SELECT r.email, c.subject, c.html, c.text,
            EXISTS(SELECT 1 FROM email_campaign_unsubscribes u WHERE u.email = r.email COLLATE NOCASE) AS unsubscribed
            FROM email_campaign_recipients r JOIN email_campaigns c ON c.id = r.campaign_id
            WHERE r.campaign_id = ? AND r.signup_id = ?`)
            .bind(job.campaign_id, job.signup_id).first<{ email: string; subject: string; html: string; text: string; unsubscribed: number }>();
        if (!message || message.unsubscribed) {
            await env.DB.prepare("UPDATE email_campaign_deliveries SET status = 'skipped' WHERE id = ? AND claim_token = ?")
                .bind(job.id, job.claim_token).run();
            continue;
        }
        const unsubscribeUrl = `https://trydigishot.com/api/email/unsubscribe?token=${job.unsubscribe_token}`;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let acceptedByProvider = false;
        try {
            const accepted = await Promise.race([
                env.EMAIL.send(campaignMessage(message.subject, message.html, message.text, message.email, unsubscribeUrl)),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error('SEND_TIMEOUT')), 15_000);
                }),
            ]);
            if (!accepted || typeof accepted.messageId !== 'string' || !accepted.messageId.trim() || accepted.messageId.length > 512) {
                throw new Error('MALFORMED_PROVIDER_SUCCESS');
            }
            acceptedByProvider = true;
            // Database failures after acceptance leave the claim protected. No resend.
            await env.DB.prepare(`UPDATE email_campaign_deliveries SET status = 'sent', provider_message_id = ?, error_code = NULL
                WHERE id = ? AND claim_token = ? AND status IN ('sending', 'uncertain')`)
                .bind(accepted.messageId, job.id, job.claim_token).run();
        } catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
            const retryDelay = acceptedByProvider ? 0 : code === 'E_RATE_LIMIT_EXCEEDED' ? 60_000 : code === 'E_DAILY_LIMIT_EXCEEDED' ? 86_400_000 : 0;
            const permanent = !acceptedByProvider && typeof code === 'string' && [
                'E_VALIDATION_ERROR', 'E_FIELD_MISSING', 'E_SENDER_NOT_VERIFIED', 'E_RECIPIENT_NOT_ALLOWED',
                'E_RECIPIENT_SUPPRESSED', 'E_SENDER_DOMAIN_NOT_AVAILABLE', 'E_CONTENT_TOO_LARGE',
                'E_HEADER_VALUE_INVALID', 'E_HEADER_NOT_ALLOWED',
            ].includes(code);
            const state = retryDelay ? (job.attempts < 5 ? 'pending' : 'failed') : permanent ? 'failed' : 'uncertain';
            await env.DB.prepare(`UPDATE email_campaign_deliveries SET status = ?, next_attempt_at = ?, error_code = ?
                WHERE id = ? AND claim_token = ? AND status = 'sending'`)
                .bind(state, Date.now() + retryDelay, retryDelay || permanent ? code : 'SEND_OUTCOME_UNCERTAIN', job.id, job.claim_token).run();
        } finally {
            clearTimeout(timer);
        }
    }
    await finishCampaigns(env);
}

/** GET displays confirmation; POST also supports RFC 8058 one-click requests. */
export async function handleCampaignUnsubscribe(request: Request, env: ServerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.origin !== 'https://trydigishot.com' && url.origin !== 'https://www.trydigishot.com') {
        return new Response('Not Found', { status: 404 });
    }
    const token = url.searchParams.get('token');
    const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff', 'Content-Type': 'text/html; charset=utf-8' };
    if (!token || !/^[a-f0-9-]{72}$/.test(token)) return new Response('Invalid link', { status: 400, headers });
    if (!['GET', 'POST'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers });
    const recipient = await env.DB.prepare(`SELECT r.email FROM email_campaign_deliveries d
        JOIN email_campaign_recipients r ON r.campaign_id = d.campaign_id AND r.signup_id = d.signup_id
        WHERE d.unsubscribe_token = ?`).bind(token).first<{ email: string }>();
    if (!recipient) return new Response('Link not found', { status: 404, headers });
    if (request.method === 'POST') {
        await env.DB.prepare('INSERT OR IGNORE INTO email_campaign_unsubscribes (email) VALUES (?)').bind(recipient.email).run();
        return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><title>Unsubscribed</title><h1>You are unsubscribed</h1><p>You will no longer receive DigiShot campaign emails.</p></html>', { headers });
    }
    return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><title>Unsubscribe</title><h1>Unsubscribe from DigiShot emails</h1><form method="post"><button type="submit">Unsubscribe</button></form></html>', { headers });
}
