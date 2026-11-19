import type { ServerEnv } from '../env.ts';

export type SecurityEnv = Partial<Pick<ServerEnv,
    'ENVIRONMENT' | 'ALLOWED_ORIGINS' | 'TURNSTILE_HOSTNAMES' | 'TURNSTILE_SECRET'
    | 'TURNSTILE_SITEKEY' | 'WAITLIST_RATE_LIMITER'
>>;

const PRODUCTION_ORIGINS = ['https://trydigishot.com', 'https://www.trydigishot.com'];
const PRODUCTION_HOSTNAMES = ['trydigishot.com', 'www.trydigishot.com'];
const LOCAL_ORIGINS = ['http://localhost:8787', 'http://127.0.0.1:8787'];
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1'];
const TEST_SECRET = '1x0000000000000000000000000000000AA';
const TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

export function isProduction(env: SecurityEnv): boolean {
    // Unknown/missing environments use production restrictions.
    return env.ENVIRONMENT !== 'local' && env.ENVIRONMENT !== 'preview';
}

function list(value: string | undefined, fallback: string[]): string[] {
    return value === undefined ? fallback : value.split(',').map(item => item.trim()).filter(Boolean);
}

export function approvedOrigins(env: SecurityEnv): string[] {
    const configured = list(env.ALLOWED_ORIGINS, env.ENVIRONMENT === 'local' ? LOCAL_ORIGINS : PRODUCTION_ORIGINS);
    return configured.filter(origin => {
        try {
            const url = new URL(origin);
            return url.origin === origin && !url.username && !url.password
                && (url.protocol === 'https:' || (env.ENVIRONMENT === 'local' && url.protocol === 'http:' && LOCAL_HOSTNAMES.includes(url.hostname)));
        } catch { return false; }
    });
}

export function hasApprovedOrigin(request: Request, env: SecurityEnv): boolean {
    const origin = request.headers.get('Origin');
    return origin !== null && approvedOrigins(env).includes(origin);
}

export function hasApprovedRequestHost(request: Request, env: SecurityEnv): boolean {
    // Zone bot protections do not cover workers.dev. Remote API requests must
    // arrive on a configured site origin; local test listeners use random ports.
    return env.ENVIRONMENT === 'local' || approvedOrigins(env).includes(new URL(request.url).origin);
}

export function corsHeaders(request: Request, env: SecurityEnv): Record<string, string> {
    const headers: Record<string, string> = {
        'Vary': 'Origin',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept',
        'Access-Control-Max-Age': '86400',
    };
    if (hasApprovedOrigin(request, env)) headers['Access-Control-Allow-Origin'] = request.headers.get('Origin')!;
    return headers;
}

export class SecurityUnavailableError extends Error {}

export class DailyLimitExceededError extends Error {
    readonly retryAfter: number;
    constructor(retryAfter: number) {
        super('DAILY_LIMIT_EXCEEDED');
        this.retryAfter = retryAfter;
    }
}

export const DAILY_LIMIT_ERROR = {
    success: false,
    code: 'DAILY_LIMIT_EXCEEDED',
    error: 'Daily request limit reached. Please try again after midnight UTC.',
} as const;

export async function checkDailyRateLimit(method: 'GET' | 'POST', env: SecurityEnv): Promise<void> {
    if (!env.WAITLIST_RATE_LIMITER) {
        if (env.ENVIRONMENT === 'local') return;
        throw new SecurityUnavailableError('DAILY_LIMIT_UNAVAILABLE');
    }
    let result: { success: boolean; retryAfter: number };
    try {
        // Stable names ensure all IPs, PoPs, hostnames and Worker instances in
        // this environment share one budget per method, including at midnight.
        result = await env.WAITLIST_RATE_LIMITER.getByName(`daily:v1:${method}`).limitDaily(method);
        if (typeof result?.success !== 'boolean' || !Number.isSafeInteger(result.retryAfter)
            || result.retryAfter < 1 || result.retryAfter > 86400) {
            throw new Error('Invalid daily budget result');
        }
    } catch {
        throw new SecurityUnavailableError('DAILY_LIMIT_UNAVAILABLE');
    }
    if (!result.success) throw new DailyLimitExceededError(result.retryAfter);
}

export async function checkNativeRateLimit(binding: RateLimit | undefined, key: string, env: SecurityEnv): Promise<boolean> {
    // Native counters are permissive; a Durable Object enforces the shared budget.
    if (env.WAITLIST_RATE_LIMITER) {
        try {
            const result = await env.WAITLIST_RATE_LIMITER.getByName(key).limit(key.startsWith('post:') ? 5 : 30);
            if (typeof result?.success !== 'boolean') throw new SecurityUnavailableError('RATE_LIMIT_UNAVAILABLE');
            if (!result.success) return false;
        } catch {
            throw new SecurityUnavailableError('RATE_LIMIT_UNAVAILABLE');
        }
    } else if (env.ENVIRONMENT !== 'local') {
        throw new SecurityUnavailableError('RATE_LIMIT_UNAVAILABLE');
    }
    if (!binding || typeof binding.limit !== 'function') {
        if (env.ENVIRONMENT !== 'local') throw new SecurityUnavailableError('RATE_LIMIT_UNAVAILABLE');
        return true;
    }
    try {
        const result = await binding.limit({ key });
        if (typeof result?.success !== 'boolean') throw new SecurityUnavailableError('RATE_LIMIT_UNAVAILABLE');
        return result.success;
    } catch {
        // A configured but broken limiter fails closed in every environment.
        throw new SecurityUnavailableError('RATE_LIMIT_UNAVAILABLE');
    }
}

export function getClientIp(request: Request, env: SecurityEnv): string {
    if (env.ENVIRONMENT !== 'local') return request.headers.get('cf-connecting-ip') || 'unknown';
    return request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip')
        || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1';
}

export type TurnstileResult =
    | { success: true }
    | { success: false; code: 'TURNSTILE_REQUIRED' | 'TURNSTILE_INVALID' | 'TURNSTILE_EXPIRED' | 'TURNSTILE_UNAVAILABLE'; status: number; message: string };

function verificationUnavailable(
    reason: 'SECRET_MISSING' | 'TEST_SECRET_FORBIDDEN' | 'SITEVERIFY_HTTP_ERROR' | 'SITEVERIFY_MALFORMED'
        | 'internal-error' | 'missing-input-secret' | 'invalid-input-secret' | 'SITEVERIFY_REQUEST_FAILED',
    httpStatus?: number
): TurnstileResult {
    // Only fixed diagnostic codes; never log the secret, token, or provider body.
    console.warn(JSON.stringify({ event: 'turnstile_verification_unavailable', code: reason, ...(httpStatus ? { http_status: httpStatus } : {}) }));
    return { success: false, code: 'TURNSTILE_UNAVAILABLE', status: 503, message: 'Server teď nemůže zkontrolovat ověření. Zkus to znovu za chvíli. The server cannot check verification right now. Please try again shortly.' };
}

export async function verifyTurnstile(token: unknown, request: Request, env: SecurityEnv, expectedAction = 'waitlist_signup'): Promise<TurnstileResult> {
    if (typeof token !== 'string' || !token.trim() || token.length > 2048) {
        return { success: false, code: 'TURNSTILE_REQUIRED', status: 400, message: 'Dokonči prosím ověření. Please complete the verification.' };
    }
    if (!env.TURNSTILE_SECRET || (isProduction(env) && /^[123]x0+AA$/.test(env.TURNSTILE_SECRET))) {
        return verificationUnavailable(env.TURNSTILE_SECRET ? 'TEST_SECRET_FORBIDDEN' : 'SECRET_MISSING');
    }

    try {
        const payload = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
        const ip = request.headers.get('cf-connecting-ip');
        if (ip) payload.set('remoteip', ip);
        const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST', body: payload, signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) return verificationUnavailable('SITEVERIFY_HTTP_ERROR', response.status);
        const data: unknown = await response.json();
        if (!data || typeof data !== 'object' || !('success' in data) || typeof data.success !== 'boolean') {
            return verificationUnavailable('SITEVERIFY_MALFORMED');
        }
        if (!data.success) {
            const codes = 'error-codes' in data && Array.isArray(data['error-codes']) ? data['error-codes'] : [];
            if (codes.includes('timeout-or-duplicate')) {
                return { success: false, code: 'TURNSTILE_EXPIRED', status: 400, message: 'Ověření vypršelo nebo již bylo použito. Ověř se znovu. Verification expired or was used. Please verify again.' };
            }
            for (const code of ['invalid-input-secret', 'missing-input-secret', 'internal-error'] as const) {
                if (codes.includes(code)) return verificationUnavailable(code);
            }
            return { success: false, code: 'TURNSTILE_INVALID', status: 400, message: 'Ověření se nezdařilo. Zkus to znovu. Verification failed. Please try again.' };
        }
        const hostnames = list(env.TURNSTILE_HOSTNAMES, env.ENVIRONMENT === 'local' ? LOCAL_HOSTNAMES : PRODUCTION_HOSTNAMES);
        const hostname = 'hostname' in data && typeof data.hostname === 'string' ? data.hostname : '';
        const action = 'action' in data ? data.action : undefined;
        // The docs show localhost/action="test"; the live dummy service also
        // returns example.com/no action with result_with_testing_key=true.
        // Both exceptions require the exact public dummy pair and an approved
        // loopback request in the explicit local environment.
        const requestHostname = new URL(request.url).hostname;
        const metadata = 'metadata' in data && data.metadata !== null && typeof data.metadata === 'object'
            ? data.metadata : null;
        const dummyResponse = (action === 'test' && LOCAL_HOSTNAMES.includes(hostname) && hostnames.includes(hostname))
            || (action === undefined && hostname === 'example.com' && metadata !== null
                && 'result_with_testing_key' in metadata && metadata.result_with_testing_key === true);
        const localDummy = env.ENVIRONMENT === 'local' && env.TURNSTILE_SECRET === TEST_SECRET
            && token === TEST_TOKEN && LOCAL_HOSTNAMES.includes(requestHostname)
            && hostnames.includes(requestHostname) && dummyResponse;
        if (!localDummy && (action !== expectedAction || !hostnames.includes(hostname))) {
            return { success: false, code: 'TURNSTILE_INVALID', status: 400, message: 'Neplatné ověření pro tento formulář. Invalid verification for this form.' };
        }
        return { success: true };
    } catch {
        return verificationUnavailable('SITEVERIFY_REQUEST_FAILED');
    }
}
