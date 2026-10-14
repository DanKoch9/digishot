import type { D1Database } from '../api/waitlist.ts';
import { buildConfirmationMessage } from './confirmation-template.ts';
import type { ConfirmationEmailMessage } from './confirmation-template.ts';

export interface ConfirmationEmailBinding {
    send(message: ConfirmationEmailMessage): Promise<{ messageId: string }>;
}

export interface ConfirmationEnv {
    DB: D1Database;
    EMAIL?: ConfirmationEmailBinding;
    CONFIRMATION_SENDING_ENABLED?: string;
    ENVIRONMENT?: string;
}

const CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
const SEND_TIMEOUT_MS = 15 * 1000;
const MAX_ATTEMPTS = 5;

// These queries are exported so tests execute the production SQL on SQLite.
export const CLAIM_CONFIRMATION_SQL = `
    UPDATE waitlist_confirmation_outbox
    SET status = 'sending', attempts = attempts + 1,
        claim_token = ?1, claimed_at = ?2, provider_message_id = NULL, error_code = NULL
    WHERE id = ?3 AND status = 'pending' AND next_attempt_at <= ?2 AND attempts < 5
    RETURNING id, signup_id, attempts, claim_token,
        (SELECT email FROM waitlist_signups
            WHERE waitlist_signups.id = waitlist_confirmation_outbox.signup_id) AS email
`;

export const DUE_CONFIRMATIONS_SQL = `
    SELECT id FROM waitlist_confirmation_outbox
    WHERE status = 'pending' AND attempts < 5 AND next_attempt_at <= ?1
    ORDER BY next_attempt_at, id LIMIT 10
`;

export const STALE_CONFIRMATIONS_SQL = `
    SELECT id, claim_token FROM waitlist_confirmation_outbox
    WHERE status = 'sending' AND claimed_at <= ?1
    ORDER BY claimed_at, id LIMIT 100
`;

export const RECOVER_CONFIRMATION_SQL = `
    UPDATE waitlist_confirmation_outbox SET status = 'uncertain', error_code = 'CLAIM_EXPIRED'
    WHERE id = ?1 AND claim_token = ?2 AND status = 'sending' AND claimed_at <= ?3
    RETURNING id
`;

export const ACCEPT_CONFIRMATION_SQL = `
    UPDATE waitlist_confirmation_outbox
    SET status = 'sent', provider_message_id = ?1, error_code = NULL
    WHERE id = ?2 AND claim_token = ?3
        AND (status IN ('sending', 'uncertain') OR (status = 'sent' AND provider_message_id = ?1))
    RETURNING id
`;

export const FINISH_CONFIRMATION_SQL = `
    UPDATE waitlist_confirmation_outbox
    SET status = ?1, next_attempt_at = ?2, error_code = ?3
    WHERE id = ?4 AND claim_token = ?5 AND status = 'sending'
    RETURNING id
`;

interface ClaimedJob {
    id: number;
    signup_id: number;
    attempts: number;
    claim_token: string;
    email: string;
}

type Rejection = { kind: 'rejected'; state: 'pending' | 'failed' | 'uncertain'; code: string; delay: number };
type SendOutcome = { kind: 'accepted'; messageId: string } | Rejection;

// Only documented structured errors with confirmed nonacceptance are retried.
// https://developers.cloudflare.com/email-service/api/send-emails/workers-api/
const RETRYABLE_CODES: Record<string, number> = {
    E_RATE_LIMIT_EXCEEDED: 60 * 1000,
    E_DAILY_LIMIT_EXCEEDED: 24 * 60 * 60 * 1000,
};
const PERMANENT_CODES = new Set([
    'E_VALIDATION_ERROR', 'E_FIELD_MISSING', 'E_TOO_MANY_RECIPIENTS',
    'E_TOO_MANY_ATTACHMENTS', 'E_SENDER_NOT_VERIFIED', 'E_RECIPIENT_NOT_ALLOWED',
    'E_RECIPIENT_SUPPRESSED', 'E_SENDER_DOMAIN_NOT_AVAILABLE', 'E_CONTENT_TOO_LARGE',
    'E_HEADER_NOT_ALLOWED', 'E_HEADER_USE_API_FIELD', 'E_HEADER_VALUE_INVALID',
    'E_HEADER_VALUE_TOO_LONG', 'E_HEADER_NAME_INVALID', 'E_HEADERS_TOO_LARGE',
    'E_HEADERS_TOO_MANY',
]);
const UNCERTAIN_CODES = new Set(['E_DELIVERY_FAILED', 'E_INTERNAL_SERVER_ERROR']);

function rejection(error: unknown, attempts: number): Rejection {
    let code: unknown;
    try {
        if (error !== null && typeof error === 'object' && 'code' in error) code = error.code;
    } catch {
        // An unreadable/unknown error is never evidence of nonacceptance.
    }
    if (typeof code === 'string' && Object.hasOwn(RETRYABLE_CODES, code)) {
        return { kind: 'rejected', state: attempts < MAX_ATTEMPTS ? 'pending' : 'failed', code, delay: RETRYABLE_CODES[code] };
    }
    if (typeof code === 'string' && PERMANENT_CODES.has(code)) {
        return { kind: 'rejected', state: 'failed', code, delay: 0 };
    }
    return {
        kind: 'rejected', state: 'uncertain', delay: 0,
        code: typeof code === 'string' && UNCERTAIN_CODES.has(code) ? code : 'UNKNOWN_PROVIDER_ERROR',
    };
}

function acceptedResult(result: unknown): SendOutcome {
    try {
        if (result !== null && typeof result === 'object' && 'messageId' in result &&
            typeof result.messageId === 'string' && result.messageId.trim().length > 0 &&
            result.messageId.length <= 512) {
            return { kind: 'accepted', messageId: result.messageId };
        }
    } catch {
        // Malformed success cannot establish nonacceptance.
    }
    return { kind: 'rejected', state: 'uncertain', code: 'MALFORMED_PROVIDER_SUCCESS', delay: 0 };
}

function sendingEnabled(env: ConfirmationEnv): env is ConfirmationEnv & { EMAIL: ConfirmationEmailBinding } {
    return env.ENVIRONMENT === 'production' && env.CONFIRMATION_SENDING_ENABLED === 'true' &&
        typeof env.EMAIL?.send === 'function';
}

async function correlation(token: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    return Array.from(new Uint8Array(digest).slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
}

function log(jobId: number | null, claim: string | null, state: string, code?: string): void {
    console.info(JSON.stringify({ event: 'waitlist_confirmation', jobId, claim, state, ...(code ? { code } : {}) }));
}

async function recordAcceptance(db: D1Database, job: ClaimedJob, messageId: string, claim: string): Promise<void> {
    // A known acceptance is retried only in D1; the email binding is never called again.
    for (let writeAttempt = 0; writeAttempt < 3; writeAttempt++) {
        try {
            const recorded = await db.prepare(ACCEPT_CONFIRMATION_SQL)
                .bind(messageId, job.id, job.claim_token).first<{ id: number }>();
            log(job.id, claim, recorded ? 'sent' : 'acceptance_unrecorded', recorded ? undefined : 'CLAIM_MISMATCH');
            return;
        } catch {
            if (writeAttempt < 2) {
                await new Promise(resolve => setTimeout(resolve, 25 * (writeAttempt + 1)));
            }
        }
    }
    // Remains sending (or uncertain after recovery). Never return it to pending.
    log(job.id, claim, 'acceptance_unrecorded', 'DATABASE_WRITE_FAILED');
}

async function recordRejection(db: D1Database, job: ClaimedJob, outcome: Rejection, claim: string): Promise<void> {
    try {
        const recorded = await db.prepare(FINISH_CONFIRMATION_SQL)
            .bind(outcome.state, Date.now() + outcome.delay, outcome.code, job.id, job.claim_token)
            .first<{ id: number }>();
        log(job.id, claim, recorded ? outcome.state : 'completion_ignored', outcome.code);
    } catch {
        // Losing the write is safer than resending; stale recovery makes it uncertain.
        log(job.id, claim, 'completion_unrecorded', 'DATABASE_WRITE_FAILED');
    }
}

async function processJob(env: ConfirmationEnv & { EMAIL: ConfirmationEmailBinding }, jobId: number): Promise<void> {
    let job: ClaimedJob | null;
    try {
        job = await env.DB.prepare(CLAIM_CONFIRMATION_SQL)
            .bind(crypto.randomUUID(), Date.now(), jobId).first<ClaimedJob>();
    } catch {
        log(jobId, null, 'claim_unrecorded', 'DATABASE_WRITE_FAILED');
        return;
    }
    if (!job) return;
    const claim = await correlation(job.claim_token);
    log(job.id, claim, 'sending');

    // The recipient comes only from the committed signup, read within the claim.
    const providerOutcome = Promise.resolve()
        .then(() => env.EMAIL.send(buildConfirmationMessage(job.email)))
        .then(acceptedResult, error => rejection(error, job.attempts));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Rejection>(resolve => {
        timer = setTimeout(() => resolve({ kind: 'rejected', state: 'uncertain', code: 'SEND_TIMEOUT', delay: 0 }), SEND_TIMEOUT_MS);
    });
    let outcome: SendOutcome;
    try {
        outcome = await Promise.race([providerOutcome, timeout]);
    } finally {
        clearTimeout(timer);
    }
    if (outcome.kind === 'accepted') {
        await recordAcceptance(env.DB, job, outcome.messageId, claim);
    } else {
        await recordRejection(env.DB, job, outcome, claim);
        if (outcome.code === 'SEND_TIMEOUT') {
            // A timeout does not cancel native sending. Keep this promise attached
            // to waitUntil; a late known acceptance may resolve the same claim.
            const lateOutcome = await providerOutcome;
            if (lateOutcome.kind === 'accepted') {
                await recordAcceptance(env.DB, job, lateOutcome.messageId, claim);
            }
        }
    }
}

export async function recoverStaleConfirmations(env: ConfirmationEnv): Promise<void> {
    const cutoff = Date.now() - CLAIM_TIMEOUT_MS;
    const stale = await env.DB.prepare(STALE_CONFIRMATIONS_SQL).bind(cutoff)
        .all<{ id: number; claim_token: string }>();
    for (const job of stale.results) {
        const recovered = await env.DB.prepare(RECOVER_CONFIRMATION_SQL)
            .bind(job.id, job.claim_token, cutoff).first<{ id: number }>();
        if (recovered) log(job.id, await correlation(job.claim_token), 'uncertain', 'CLAIM_EXPIRED');
    }
}

/** Call only after the registration transaction has committed. */
export async function processSignupConfirmation(env: ConfirmationEnv, signupId: number): Promise<void> {
    if (!sendingEnabled(env)) return;
    try {
        const job = await env.DB.prepare('SELECT id FROM waitlist_confirmation_outbox WHERE signup_id = ?1')
            .bind(signupId).first<{ id: number }>();
        if (job) await processJob(env, job.id);
    } catch {
        log(null, null, 'processing_failed', 'DATABASE_READ_FAILED');
    }
}

/** The scheduled handler recovers abandoned claims and considers at most ten jobs. */
export async function processDueConfirmations(env: ConfirmationEnv): Promise<void> {
    try {
        await recoverStaleConfirmations(env);
        if (!sendingEnabled(env)) return;
        const due = await env.DB.prepare(DUE_CONFIRMATIONS_SQL).bind(Date.now()).all<{ id: number }>();
        const outcomes = await Promise.allSettled(due.results.map(job => processJob(env, job.id)));
        outcomes.forEach((outcome, index) => {
            if (outcome.status === 'rejected') {
                log(due.results[index].id, null, 'processing_failed', 'PROCESSOR_FAILED');
            }
        });
    } catch {
        log(null, null, 'processing_failed', 'DATABASE_READ_FAILED');
    }
}
