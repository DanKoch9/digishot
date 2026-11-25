import type { ServerEnv } from '../env.ts';
import { adminPasswordHash, hasAdminRequestHost } from './admin.ts';
import { parseAdminPasswordHash } from './admin-password.ts';

export const ADMIN_SESSION_SECONDS = 8 * 60 * 60;

export function adminJson(value: unknown, status = 200): Response {
    return Response.json(value, { status, headers: {
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
    } });
}

export async function sessionDigest(value: string): Promise<string> {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function sessionCookieName(env: ServerEnv): string {
    return env.ENVIRONMENT === 'local' ? 'digishot-admin-local' : '__Host-digishot-admin';
}

export function sessionCookie(env: ServerEnv, token: string, maxAge: number): string {
    return `${sessionCookieName(env)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${env.ENVIRONMENT === 'local' ? '' : '; Secure'}`;
}

export function readSessionToken(request: Request, env: ServerEnv): string | undefined {
    const cookies = (request.headers.get('Cookie') || '').split(';').map(value => value.trim())
        .filter(value => value.startsWith(`${sessionCookieName(env)}=`));
    if (cookies.length !== 1) return;
    const token = cookies[0].slice(sessionCookieName(env).length + 1);
    return /^[0-9a-f]{64}$/.test(token) ? token : undefined;
}

/** Every admin API validates host, current hash, revocable session and CSRF origin. */
export async function requireAdminSession(request: Request, env: ServerEnv): Promise<Response | null> {
    if (!hasAdminRequestHost(request, env)) return adminJson({ error: 'Host is not allowed' }, 403);
    if (!parseAdminPasswordHash(adminPasswordHash(env))) return adminJson({ error: 'Admin password is not configured' }, 503);
    if (request.headers.get('Sec-Fetch-Site') === 'cross-site'
        || (request.method !== 'GET' && request.headers.get('Origin') !== new URL(request.url).origin)) {
        return adminJson({ error: 'Same-origin request required' }, 403);
    }
    const token = readSessionToken(request, env);
    if (!token) return adminJson({ error: 'Sign in to continue' }, 401);
    try {
        const session = await env.DB.prepare(`SELECT token_hash FROM admin_sessions
            WHERE token_hash = ? AND environment = ? AND origin = ? AND credential_hash = ? AND expires_at > ?`)
            .bind(await sessionDigest(token), env.ENVIRONMENT, new URL(request.url).origin,
                await sessionDigest(adminPasswordHash(env)!), Date.now()).first();
        return session ? null : adminJson({ error: 'Your session has expired. Sign in again.' }, 401);
    } catch { return adminJson({ error: 'Sign-in service is temporarily unavailable' }, 503); }
}
