/**
 * DigiShot Drop Waitlist - Cloudflare Worker / Pages Functions API
 * File: functions/api/waitlist.ts
 *
 * Production O(1) D1 Architecture:
 * - Self-bootstraps table & B-Tree indexes on empty local/prod DBs
 * - Single-query atomic Upsert (1 D1 roundtrip per POST, 1 index row read)
 * - O(1) DESC index tip lookup for total count (1 row read instead of full table scan)
 * - Isolate Memory Cache (5s) + Cloudflare Edge Cache (15s)
 * - Dual-layer Rate Limiting (Isolate Memory + Cloudflare Native Binding)
 * - Zero PII leaks
 */

export interface D1PreparedStatement {
    bind(...values: unknown[]): D1PreparedStatement;
    first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
    run<T = Record<string, unknown>>(): Promise<{ success: boolean; meta: T }>;
    all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

export interface D1Database {
    prepare(query: string): D1PreparedStatement;
    batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]>;
}

export interface ExecutionContext {
    waitUntil(promise: Promise<unknown>): void;
    passThroughOnException(): void;
}

export interface Fetcher {
    fetch(request: Request | string, init?: RequestInit): Promise<Response>;
}

export interface RateLimitBinding {
    limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
    DB: D1Database;
    ASSETS?: Fetcher;
    DEFAULT_DISCOUNT_CODE?: string;
    CORS_ALLOW_ORIGIN?: string;
    WAITLIST_POST_LIMITER?: RateLimitBinding;
    WAITLIST_GET_LIMITER?: RateLimitBinding;
}

export interface WaitlistRequestBody {
    email?: string;
    name?: string;
    phone?: string;
    variant?: string;
    source?: string;
}

interface UpsertRow {
    id: number;
    vip_number: number;
    variant: string;
    discount_code: string;
    created_at: string;
    max_vip: number;
}

const DROP_CAPACITY = 75;
const MAX_REQUEST_BODY_BYTES = 4096;
const EDGE_CACHE_KEY = 'https://cache.digishot.internal/api/waitlist/total-count-v3';

// =============================================================================
// 1. Auto-Bootstrap Schema & B-Tree Indexes (Runs once per Worker Isolate)
// =============================================================================

let schemaInitialized = false;

async function ensureSchema(db: D1Database): Promise<void> {
    if (schemaInitialized) return;
    try {
        await db.batch([
            db.prepare(`
        CREATE TABLE IF NOT EXISTS waitlist_signups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          email TEXT NOT NULL UNIQUE,
          name TEXT,
          phone TEXT,
          variant TEXT NOT NULL DEFAULT 'blush',
          discount_code TEXT NOT NULL DEFAULT 'DROP20',
          vip_number INTEGER NOT NULL,
          source TEXT NOT NULL DEFAULT 'modal',
          ip_country TEXT,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        )
      `),
            db.prepare(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_email
        ON waitlist_signups(email)
      `),
            db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_waitlist_vip_number_desc
        ON waitlist_signups(vip_number DESC)
      `),
        ]);
        schemaInitialized = true;
    } catch (err) {
        console.warn('[D1 Schema Auto-Init Notice]:', err);
        throw err;
    }
}

// =============================================================================
// 2. Dual-Layer Rate Limiter (Isolate Memory + Cloudflare Native Binding)
// =============================================================================

const memoryRateMap = new Map<string, { count: number; resetAt: number }>();

async function checkRateLimit(
    binding: RateLimitBinding | undefined,
    key: string,
    maxRequests: number,
    windowSeconds: number
): Promise<boolean> {
    const now = Date.now();

    if (memoryRateMap.size > 4000) {
        for (const [k, v] of memoryRateMap) {
            if (v.resetAt <= now) memoryRateMap.delete(k);
        }
    }

    // Layer 1: In-memory isolate guard (instant, works in local dev, preview & prod)
    const entry = memoryRateMap.get(key);
    if (!entry || entry.resetAt <= now) {
        memoryRateMap.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    } else {
        entry.count += 1;
        if (entry.count > maxRequests) {
            return false;
        }
    }

    // Layer 2: Cloudflare Native Rate Limiting binding
    if (binding && typeof binding.limit === 'function') {
        try {
            const { success } = await binding.limit({ key });
            if (!success) return false;
        } catch (err) {
            console.warn('[RateLimit Binding Error]:', err);
        }
    }

    return true;
}

// =============================================================================
// 3. Headers, IP & Response Helpers
// =============================================================================

function getCorsHeaders(env?: Env): Record<string, string> {
    return {
        'Access-Control-Allow-Origin': env?.CORS_ALLOW_ORIGIN || '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, Accept',
        'Access-Control-Max-Age': '86400',
    };
}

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
    env?: Env,
    extraHeaders?: Record<string, string>
): Response {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            ...getCorsHeaders(env),
            ...getSecurityHeaders(),
            ...(extraHeaders || {}),
        },
    });
}

function errorResponse(
    message: string,
    status = 400,
    details?: unknown,
    env?: Env,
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

function getClientIp(request: Request): string {
    return (
        request.headers.get('cf-connecting-ip') ||
        request.headers.get('x-real-ip') ||
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        '127.0.0.1'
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
// 5. O(1) Edge-Cached Counter (1 Row Read via DESC Index Tip + Edge Cache)
// =============================================================================

let memoryCountCache: { total: number; expiresAt: number } | null = null;

function getEdgeCache(): Cache | null {
    try {
        if (typeof caches !== 'undefined' && 'default' in caches) {
            return (caches as unknown as { default: Cache }).default;
        }
    } catch {
        // Ignore in environments without Cache API
    }
    return null;
}

async function getTotalSignupsCached(env: Env, ctx?: ExecutionContext): Promise<number> {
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

    // 3. O(1) B-tree tip read on `idx_waitlist_vip_number_desc` (strictly 1 row read!)
    await ensureSchema(env.DB);
    const row = await env.DB.prepare(
        `SELECT COALESCE(MAX(vip_number), 0) AS total FROM waitlist_signups`
    ).first<{ total: number }>();

    const total = row?.total ?? 0;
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
    const currentMax = memoryCountCache?.total ?? 0;
    const latestTotal = Math.max(currentMax, newTotal);
    memoryCountCache = { total: latestTotal, expiresAt: Date.now() + 5000 };

    const edgeCache = getEdgeCache();
    if (!edgeCache) return;

    const cacheRes = new Response(JSON.stringify({ total: latestTotal }), {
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

export async function onRequestOptions(context: { env: Env }): Promise<Response> {
    return new Response(null, {
        status: 204,
        headers: getCorsHeaders(context.env),
    });
}

export async function onRequestGet(context: {
    request: Request;
    env: Env;
    ctx?: ExecutionContext;
}): Promise<Response> {
    const { request, env, ctx } = context;

    if (!env.DB) {
        return errorResponse('Database connection not configured (env.DB is missing)', 500, null, env);
    }

    const clientIp = getClientIp(request);
    const allowed = await checkRateLimit(env.WAITLIST_GET_LIMITER, `get:${clientIp}`, 30, 60);
    if (!allowed) {
        return errorResponse(
            'Příliš mnoho požadavků. Zkuste to prosím znovu za chvíli.',
            429,
            null,
            env,
            { 'Retry-After': '60' }
        );
    }

    try {
        const total = await getTotalSignupsCached(env, ctx);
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
            { 'Cache-Control': 'public, max-age=10, s-maxage=15, stale-while-revalidate=30' }
        );
    } catch (err: unknown) {
        console.error('[Waitlist GET Error]:', err);
        return errorResponse('Internal server error', 500, null, env);
    }
}

export async function onRequestPost(context: {
    request: Request;
    env: Env;
    ctx?: ExecutionContext;
}): Promise<Response> {
    const { request, env, ctx } = context;

    if (!env.DB) {
        return errorResponse('Database connection not configured (env.DB is missing)', 500, null, env);
    }

    // 1. Rate Limit Check BEFORE parsing JSON or touching D1
    const clientIp = getClientIp(request);
    const allowed = await checkRateLimit(env.WAITLIST_POST_LIMITER, `post:${clientIp}`, 5, 60);
    if (!allowed) {
        return errorResponse(
            'Příliš mnoho pokusů o registraci. Zkuste to prosím znovu za minutu.',
            429,
            null,
            env,
            { 'Retry-After': '60' }
        );
    }

    // 2. Parse & Validate Body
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

    const name = sanitizeText(body.name, 100);
    const phone = sanitizeText(body.phone, 30);
    const variant = sanitizeVariant(body.variant);
    const discountCode = env.DEFAULT_DISCOUNT_CODE || 'DROP20';
    const source = sanitizeText(body.source, 50) || 'modal';
    const ipCountry =
        request.headers.get('cf-ipcountry') || request.headers.get('CF-IPCountry') || null;
    const nowIso = new Date().toISOString();

    try {
        await ensureSchema(env.DB);

        // 3. Single-Query Atomic Upsert (1 D1 roundtrip total!)
        // - Uses `idx_waitlist_email` for O(1) conflict detection
        // - Uses `idx_waitlist_vip_number_desc` for O(1) next vip_number assignment
        // - Never overwrites an existing user's name or phone once set (`COALESCE(waitlist_signups.name, excluded.name)`)
        // - Keeps the originally registered variant on duplicate signups
        // - Compares `created_at` against `nowIso` to know if this row was just inserted or already existed
        const record = await env.DB.prepare(
            `INSERT INTO waitlist_signups (
                email, name, phone, variant, discount_code, vip_number, source, ip_country, created_at
            )
             VALUES (
                        ?1, ?2, ?3, ?4, ?5,
                        (SELECT COALESCE(MAX(vip_number), 0) + 1 FROM waitlist_signups),
                        ?6, ?7, ?8
                    )
                 ON CONFLICT(email) DO UPDATE SET
                name = COALESCE(waitlist_signups.name, excluded.name),
                                           phone = COALESCE(waitlist_signups.phone, excluded.phone)
                                           RETURNING
                                           id,
                                           vip_number,
                                           variant,
                                           discount_code,
                                           created_at,
                                           (SELECT COALESCE(MAX(vip_number), 0) FROM waitlist_signups) AS max_vip`
        )
            .bind(email, name, phone, variant, discountCode, source, ipCountry, nowIso)
            .first<UpsertRow>();

        if (!record) {
            throw new Error('D1 Upsert returned empty result');
        }

        const isNewSignup = record.created_at === nowIso;

        // Update Edge & Isolate Cache with the exact current max vip_number
        await setEdgeCountCache(record.max_vip || record.vip_number, ctx);

        return jsonResponse(
            {
                success: true,
                discount_code: record.discount_code || discountCode,
                message: isNewSignup
                    ? 'Úspěšně zařazeno na waitlist'
                    : 'Už jsi na waitlistu! Potvrzení a kód jsme ti odeslali na e-mail.',
                alreadyRegistered: !isNewSignup,
                data: {
                    vip_number: record.vip_number,
                    variant: record.variant,
                    discountCode: record.discount_code || discountCode,
                    createdAt: record.created_at,
                },
            },
            isNewSignup ? 201 : 200,
            env
        );
    } catch (err: unknown) {
        console.error('[Waitlist POST Error]:', err);
        return errorResponse('Internal server error. Please try again later.', 500, null, env);
    }
}

export async function onRequest(context: {
    request: Request;
    env: Env;
    ctx?: ExecutionContext;
}): Promise<Response> {
    const method = context.request.method.toUpperCase();
    if (method === 'OPTIONS') return onRequestOptions(context);
    if (method === 'GET') return onRequestGet(context);
    if (method === 'POST') return onRequestPost(context);

    return errorResponse(`Method ${method} Not Allowed`, 405, null, context.env);
}

export default {
    fetch: (request: Request, env: Env, ctx?: ExecutionContext) =>
        onRequest({ request, env, ctx }),
};
