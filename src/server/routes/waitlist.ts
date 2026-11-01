/**
 * DigiShot Drop Waitlist - native Worker route
 *
 * Private D1 signup bookkeeping:
 * - Self-bootstraps signup table, indexes, counters & triggers on empty DBs
 * - Atomic insert/enrichment + record read (1 D1 roundtrip per POST)
 * - Cumulative additions assign VIP numbers without reusing deleted numbers
 * - Shared per-IP rate limits (Durable Objects + native binding)
 * - Uniform signup acknowledgements; public aggregate counts contain no record details
 */

import { BOOTSTRAP_STATEMENTS } from '../lib/schema.ts';
import { processSignupConfirmation } from '../lib/confirmations.ts';
import type { ServerEnv } from '../env.ts';
import {
    checkDailyRateLimit, checkNativeRateLimit, corsHeaders, getClientIp, hasApprovedOrigin, hasApprovedRequestHost,
    DAILY_LIMIT_ERROR, DailyLimitExceededError, SecurityUnavailableError, verifyTurnstile,
} from '../lib/security.ts';

export interface WaitlistRequestBody {
    email?: string;
    name?: string;
    phone?: string;
    variant?: string;
    source?: string;
    'cf-turnstile-response'?: string;
}

interface UpsertRow {
    id: number;
    total: number;
}

const DROP_CAPACITY = 75;
const SLOWDOWN_START = DROP_CAPACITY - 13;
const SIGNUP_TARGET = 150;
const MAX_REQUEST_BODY_BYTES = 4096;
const EDGE_CACHE_KEY = 'https://cache.digishot.internal/api/waitlist/total-count-v4';

function publicSignupCount(total: number): number {
    if (total <= SLOWDOWN_START) return total;
    // Spread the final 13 displayed places over real signups 63–150.
    // Round down so the displayed goal is reached only at the real target.
    return Math.min(DROP_CAPACITY, SLOWDOWN_START + Math.floor(
        (total - SLOWDOWN_START) * (DROP_CAPACITY - SLOWDOWN_START) / (SIGNUP_TARGET - SLOWDOWN_START)
    ));
}

// =============================================================================
// 1. Auto-Bootstrap Schema, Counters & Triggers (Runs once per Worker Isolate)
// =============================================================================

const initializedDatabases = new WeakMap<D1Database, Promise<void>>();

async function ensureSchema(db: D1Database): Promise<void> {
    const existing = initializedDatabases.get(db);
    if (existing) return existing;
    const initialization = db.batch(BOOTSTRAP_STATEMENTS.map(sql => db.prepare(sql))).then(() => {});
    initializedDatabases.set(db, initialization);
    try {
        await initialization;
    } catch (err) {
        initializedDatabases.delete(db);
        console.warn(JSON.stringify({ event: 'waitlist_schema_failed', code: 'DATABASE_UNAVAILABLE' }));
        throw err;
    }
}

// =============================================================================
// 2. Shared Remote Rate Limiter / Local Memory Fallback
// =============================================================================

const memoryRateMap = new Map<string, { count: number; resetAt: number }>();

async function checkRateLimit(
    binding: RateLimit | undefined,
    key: string,
    maxRequests: number,
    windowSeconds: number,
    env: ServerEnv
): Promise<boolean> {
    if (env.WAITLIST_RATE_LIMITER || env.ENVIRONMENT !== 'local') {
        return checkNativeRateLimit(binding, key, env);
    }
    const now = Date.now();

    if (memoryRateMap.size > 4000) {
        for (const [k, v] of memoryRateMap) {
            if (v.resetAt <= now) memoryRateMap.delete(k);
        }
    }

    // Explicit local development may run without Cloudflare bindings.
    const entry = memoryRateMap.get(key);
    if (!entry || entry.resetAt <= now) {
        memoryRateMap.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    } else {
        entry.count += 1;
        if (entry.count > maxRequests) {
            return false;
        }
    }

    return checkNativeRateLimit(binding, key, env);
}

// =============================================================================
// 3. Headers, IP & Response Helpers
// =============================================================================

function getSecurityHeaders(): Record<string, string> {
    return {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
    };
}

function jsonResponse(
    data: unknown,
    status = 200,
    env?: ServerEnv,
    extraHeaders?: Record<string, string>
): Response {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            ...getSecurityHeaders(),
            ...(extraHeaders || {}),
        },
    });
}

function errorResponse(
    message: string,
    status = 400,
    details?: unknown,
    env?: ServerEnv,
    extraHeaders?: Record<string, string>
): Response {
    return jsonResponse(
        {
            success: false,
            error: message,
            ...(details ? { details } : {}),
        },
        status,
        env,
        extraHeaders
    );
}

class PayloadTooLargeError extends Error {}

async function readLimitedRequestBody(request: Request): Promise<string> {
    const contentLength = request.headers.get('Content-Length');
    if (contentLength && Number(contentLength) > MAX_REQUEST_BODY_BYTES) {
        await request.body?.cancel().catch(() => {});
        throw new PayloadTooLargeError('Payload too large.');
    }

    if (!request.body) return '';

    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let bytesRead = 0;
    let body = '';

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) return body + decoder.decode();

            bytesRead += value.byteLength;
            if (bytesRead > MAX_REQUEST_BODY_BYTES) {
                await reader.cancel().catch(() => {});
                throw new PayloadTooLargeError('Payload too large.');
            }

            body += decoder.decode(value, { stream: true });
        }
    } finally {
        reader.releaseLock();
    }
}

// =============================================================================
// 4. Validation & Sanitization
// =============================================================================

const EMAIL_REGEX =
    /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const ALLOWED_VARIANTS = new Set([
    'blush',
    'sage',
    'slate',
    'classic',
    'brown',
    'noir',
    'black',
    'white',
    'purple',
]);

function sanitizeEmail(email: unknown): string | null {
    if (typeof email !== 'string') return null;
    const trimmed = email.trim().toLowerCase();
    if (trimmed.length === 0 || trimmed.length > 254) return null;
    if (!EMAIL_REGEX.test(trimmed)) return null;
    return trimmed;
}

function sanitizeText(value: unknown, maxLength = 100): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.slice(0, maxLength) : null;
}

function sanitizeVariant(variant: unknown): string {
    if (typeof variant === 'string') {
        const clean = variant.trim().toLowerCase();
        if (ALLOWED_VARIANTS.has(clean)) return clean;
    }
    return 'blush';
}

// =============================================================================
// 5. O(1) Edge-Cached Counter (1 Counter Row Read + Edge Cache)
// =============================================================================

let memoryCountCache: { total: number; expiresAt: number } | null = null;

function getEdgeCache(): Cache | null {
    try {
        if (typeof caches !== 'undefined' && 'default' in caches) {
            return caches.default;
        }
    } catch {
        // Ignore in environments without Cache API
    }
    return null;
}

async function getTotalSignupsCached(env: ServerEnv, ctx?: ExecutionContext): Promise<number> {
    const now = Date.now();

    // 1. Isolate memory cache (5s TTL, 0 D1 reads)
    if (memoryCountCache && memoryCountCache.expiresAt > now) {
        return memoryCountCache.total;
    }

    // 2. Cloudflare Edge Cache API (15s TTL, 0 D1 reads across the PoP)
    const edgeCache = getEdgeCache();
    if (edgeCache) {
        try {
            const cachedRes = await edgeCache.match(EDGE_CACHE_KEY);
            if (cachedRes) {
                const data = (await cachedRes.json()) as { total?: number };
                if (typeof data.total === 'number') {
                    memoryCountCache = { total: data.total, expiresAt: now + 5000 };
                    return data.total;
                }
            }
        } catch {
            // Fall through to D1
        }
    }

    // 3. O(1) primary-key lookup, independent of the signup table's size.
    await ensureSchema(env.DB);
    const row = await env.DB.prepare(
        `SELECT rows_added - rows_deleted AS total FROM waitlist_stats WHERE id = 1`
    ).first<{ total: number }>();

    if (!row) throw new Error('D1 counter row is missing');
    const total = row.total;
    memoryCountCache = { total, expiresAt: now + 5000 };

    if (edgeCache) {
        const cacheRes = new Response(JSON.stringify({ total }), {
            headers: {
                'Content-Type': 'application/json',
                'Cache-Control': 'public, max-age=15, s-maxage=15',
            },
        });
        const putPromise = edgeCache.put(EDGE_CACHE_KEY, cacheRes).catch(() => {});
        if (ctx?.waitUntil) {
            ctx.waitUntil(putPromise);
        } else {
            await putPromise;
        }
    }

    return total;
}

async function setEdgeCountCache(newTotal: number, ctx?: ExecutionContext): Promise<void> {
    memoryCountCache = { total: newTotal, expiresAt: Date.now() + 5000 };

    const edgeCache = getEdgeCache();
    if (!edgeCache) return;

    const cacheRes = new Response(JSON.stringify({ total: newTotal }), {
        headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=15, s-maxage=15',
        },
    });
    const putPromise = edgeCache.put(EDGE_CACHE_KEY, cacheRes).catch(() => {});
    if (ctx?.waitUntil) {
        ctx.waitUntil(putPromise);
    } else {
        await putPromise;
    }
}

// =============================================================================
// 6. Request Handlers
// =============================================================================

export async function handleWaitlistOptions(request: Request, env: ServerEnv): Promise<Response> {
    if (!hasApprovedOrigin(request, env)) {
        return errorResponse('Origin is not allowed', 403, null, env);
    }
    return new Response(null, {
        status: 204,
        headers: corsHeaders(request, env),
    });
}

export async function handleWaitlistGet(request: Request, env: ServerEnv, ctx?: ExecutionContext): Promise<Response> {
    if (!env.DB) {
        return errorResponse('Database connection not configured (env.DB is missing)', 500, null, env);
    }

    const clientIp = getClientIp(request, env);
    let allowed: boolean;
    try {
        allowed = await checkRateLimit(env.WAITLIST_GET_LIMITER, `get:${clientIp}`, 30, 60, env);
        if (allowed) await checkDailyRateLimit('GET', env);
    } catch (error) {
        if (error instanceof DailyLimitExceededError) {
            return jsonResponse(DAILY_LIMIT_ERROR, 503, env, { 'Retry-After': String(error.retryAfter) });
        }
        if (!(error instanceof SecurityUnavailableError)) throw error;
        return errorResponse('Security service unavailable. Please try again later.', 503, null, env);
    }
    if (!allowed) {
        return errorResponse(
            "418 I'm a teapot",
            429,
            null,
            env,
            { 'Retry-After': '60' }
        );
    }

    try {
        const total = publicSignupCount(await getTotalSignupsCached(env, ctx));
        const remaining = Math.max(0, DROP_CAPACITY - total);

        return jsonResponse(
            {
                success: true,
                stats: {
                    totalSignups: total,
                    remainingSignups: remaining,
                },
            },
            200,
            env,
            { 'Cache-Control': 'no-store' }
        );
    } catch (err: unknown) {
        console.error(JSON.stringify({ event: 'waitlist_get_failed', code: 'DATABASE_UNAVAILABLE' }));
        return errorResponse('Internal server error', 500, null, env);
    }
}

export async function handleWaitlistPost(request: Request, env: ServerEnv, ctx?: ExecutionContext): Promise<Response> {
    if (!hasApprovedOrigin(request, env)) {
        return errorResponse('Origin is not allowed', 403, null, env);
    }

    if (!env.DB) {
        return errorResponse('Database connection not configured (env.DB is missing)', 500, null, env);
    }

    // 1. Rate Limit Check BEFORE parsing JSON or touching D1
    const clientIp = getClientIp(request, env);
    let allowed: boolean;
    try {
        allowed = await checkRateLimit(env.WAITLIST_POST_LIMITER, `post:${clientIp}`, 5, 60, env);
        if (allowed) await checkDailyRateLimit('POST', env);
    } catch (error) {
        if (error instanceof DailyLimitExceededError) {
            return jsonResponse(DAILY_LIMIT_ERROR, 503, env, { 'Retry-After': String(error.retryAfter) });
        }
        if (!(error instanceof SecurityUnavailableError)) throw error;
        return jsonResponse({ success: false, error: 'Ochrana formuláře je dočasně nedostupná. Form security is temporarily unavailable.', code: 'SECURITY_UNAVAILABLE' }, 503, env);
    }
    if (!allowed) {
        return errorResponse(
            "418 I'm a teapot",
            429,
            null,
            env,
            { 'Retry-After': '60' }
        );
    }

    // 2. Parse & Validate Body
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return errorResponse('Expected application/json', 415, null, env);
    }
    let body: WaitlistRequestBody;
    try {
        const rawBody = await readLimitedRequestBody(request);
        if (!rawBody || rawBody.trim() === '') {
            return errorResponse('Request body is empty. Expected JSON payload.', 400, null, env);
        }
        body = JSON.parse(rawBody);
    } catch (err: unknown) {
        if (err instanceof PayloadTooLargeError) {
            return errorResponse('Payload too large.', 413, null, env);
        }
        return errorResponse('Invalid JSON payload in request body', 400, null, env);
    }

    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return errorResponse('Request body must be a JSON object', 400, null, env);
    }

    const email = sanitizeEmail(body.email);
    if (!email) {
        return errorResponse('A valid email address is required', 400, { field: 'email' }, env);
    }

    const verification = await verifyTurnstile(body['cf-turnstile-response'], request, env);
    if (!verification.success) {
        return jsonResponse({ success: false, error: verification.message, code: verification.code }, verification.status, env);
    }

    const name = sanitizeText(body.name, 100);
    const phone = sanitizeText(body.phone, 40);
    const variant = sanitizeVariant(body.variant);
    const discountCode = env.DEFAULT_DISCOUNT_CODE || 'DROP20';
    const source = sanitizeText(body.source, 50) || 'modal';
    const ipCountry =
        request.headers.get('cf-ipcountry') || request.headers.get('CF-IPCountry') || null;
    const nowIso = new Date().toISOString();

    try {
        await ensureSchema(env.DB);

        // INSERT RETURNING distinguishes new rows even when timestamps collide.
        // All three statements and signup/outbox/counter triggers commit together.
        const [inserted, , result] = await env.DB.batch<UpsertRow>([
            env.DB.prepare(`
                INSERT INTO waitlist_signups (
                    email, name, variant, discount_code, vip_number, source, ip_country, created_at, phone
                )
                VALUES (
                    ?1, ?2, ?3, ?4,
                    (SELECT rows_added + 1 FROM waitlist_stats WHERE id = 1),
                    ?5, ?6, ?7, ?8
                )
                ON CONFLICT(email) DO NOTHING RETURNING id
            `).bind(email, name, variant, discountCode, source, ipCountry, nowIso, phone),
            env.DB.prepare(`
                UPDATE waitlist_signups
                SET name = COALESCE(name, ?1), phone = COALESCE(phone, ?2)
                WHERE email = ?3
            `).bind(name, phone, email),
            env.DB.prepare(`
                SELECT signups.id, stats.rows_added - stats.rows_deleted AS total
                FROM waitlist_signups AS signups CROSS JOIN waitlist_stats AS stats
                WHERE signups.email = ?1 AND stats.id = 1
            `).bind(email),
        ]);
        const record = result?.results?.[0];

        if (!record) {
            throw new Error('D1 Upsert returned empty result');
        }

        const isNewSignup = (inserted?.results?.length || 0) === 1;

        if (isNewSignup && ctx) {
            ctx.waitUntil(processSignupConfirmation(env, record.id).catch(() => {
                console.error(JSON.stringify({ event: 'confirmation_start_failed', signup_id: record.id, code: 'PROCESSOR_ERROR' }));
            }));
        }

        await setEdgeCountCache(record.total, ctx);

        // A successful challenge does not prove ownership of the submitted
        // mailbox. Do not disclose whether it exists or return its stored data.
        return jsonResponse(
            { success: true, message: 'If your email is registered, you will receive waitlist updates.' },
            200,
            env
        );
    } catch (err: unknown) {
        console.error(JSON.stringify({ event: 'waitlist_post_failed', code: 'DATABASE_UNAVAILABLE' }));
        return errorResponse('Internal server error. Please try again later.', 500, null, env);
    }
}

export async function handleWaitlistRequest(request: Request, env: ServerEnv, ctx?: ExecutionContext): Promise<Response> {
    const method = request.method.toUpperCase();
    let response: Response;
    if (!hasApprovedRequestHost(request, env)) response = errorResponse('Host is not allowed', 403, null, env);
    else if (method === 'OPTIONS') response = await handleWaitlistOptions(request, env);
    else if (method === 'GET') response = await handleWaitlistGet(request, env, ctx);
    else if (method === 'POST') response = await handleWaitlistPost(request, env, ctx);
    else response = errorResponse(`Method ${method} Not Allowed`, 405, null, env);
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    for (const [name, value] of Object.entries(corsHeaders(request, env))) headers.set(name, value);
    return new Response(response.body, { status: response.status, headers });
}
