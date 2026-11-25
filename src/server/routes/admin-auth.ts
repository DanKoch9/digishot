import type { ServerEnv } from '../env.ts';
import { adminPasswordHash, hasAdminRequestHost } from '../lib/admin.ts';
import { parseAdminPasswordHash } from '../lib/admin-password.ts';
import { ADMIN_SESSION_SECONDS, adminJson, readSessionToken, requireAdminSession, sessionCookie, sessionDigest } from '../lib/admin-session.ts';

async function readPassword(request: Request): Promise<string> {
    if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') throw new Error('Invalid body');
    const reader = request.body?.getReader();
    if (!reader) throw new Error('Invalid body');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 4096) { await reader.cancel(); throw new Error('Invalid body'); }
            chunks.push(value);
        }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const body = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof body?.password !== 'string' || !body.password.length
        || new TextEncoder().encode(body.password).length > 1024) throw new Error('Invalid password');
    return body.password;
}

export async function handleAdminAuth(request: Request, env: ServerEnv): Promise<Response> {
    if (!hasAdminRequestHost(request, env)) return adminJson({ error: 'Host is not allowed' }, 403);
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    if (path === '/api/admin/auth/session' && request.method === 'GET') {
        return await requireAdminSession(request, env) || adminJson({ authenticated: true });
    }
    if (!['/api/admin/auth/login', '/api/admin/auth/logout'].includes(path) || request.method !== 'POST') {
        return adminJson({ error: 'Not found' }, 404);
    }
    const origin = new URL(request.url).origin;
    if (request.headers.get('Origin') !== origin || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
        return adminJson({ error: 'Same-origin request required' }, 403);
    }
    try {
        if (path.endsWith('/logout')) {
            const token = readSessionToken(request, env);
            if (token) await env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash = ? AND environment = ? AND origin = ?')
                .bind(await sessionDigest(token), env.ENVIRONMENT, origin).run();
            const response = adminJson({ authenticated: false });
            response.headers.set('Set-Cookie', sessionCookie(env, '', 0));
            return response;
        }
        const configured = adminPasswordHash(env);
        if (!parseAdminPasswordHash(configured)) return adminJson({ error: 'Admin password is not configured' }, 503);
        // Shared, persistent budgets apply before body parsing or costly verification.
        // Five attempts/minute globally also bounds aggregate CPU across many client IPs.
        if (!env.WAITLIST_RATE_LIMITER) throw new Error('Limiter unavailable');
        for (const key of ['all', `ip:${request.headers.get('CF-Connecting-IP') || 'unknown'}`]) {
            const result = await env.WAITLIST_RATE_LIMITER.getByName(`admin-login:v1:${env.ENVIRONMENT}:${key}`).limit(5);
            if (typeof result?.success !== 'boolean') throw new Error('Limiter unavailable');
            if (!result.success) {
                const response = adminJson({ error: 'Too many sign-in attempts. Try again in a minute.' }, 429);
                response.headers.set('Retry-After', '60');
                return response;
            }
        }
        let password: string;
        try { password = await readPassword(request); }
        catch { return adminJson({ error: 'Enter a password of at most 1024 bytes' }, 400); }
        if (!env.ADMIN_AUTHENTICATOR) throw new Error('Authenticator unavailable');
        let verification;
        try { verification = await env.ADMIN_AUTHENTICATOR.getByName(`admin-login:v1:${env.ENVIRONMENT}`).verify(password); }
        finally { password = ''; }
        if (verification.status === 'limited') {
            const response = adminJson({ error: 'Sign-in attempt limit reached. Try again later.' }, 429);
            response.headers.set('Retry-After', '60');
            return response;
        }
        if (verification.status !== 'ok') throw new Error('Authenticator unavailable');
        if (!verification.verified) return adminJson({ error: 'Incorrect password' }, 401);
        if (verification.credentialHash !== await sessionDigest(configured!)) throw new Error('Password configuration changed');
        const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
        const now = Date.now();
        const oldToken = readSessionToken(request, env);
        await env.DB.batch([
            env.DB.prepare('DELETE FROM admin_sessions WHERE expires_at <= ? OR token_hash = ?')
                .bind(now, oldToken ? await sessionDigest(oldToken) : ''),
            env.DB.prepare('INSERT INTO admin_sessions (token_hash, environment, origin, credential_hash, expires_at) VALUES (?, ?, ?, ?, ?)')
                .bind(await sessionDigest(token), env.ENVIRONMENT, origin, await sessionDigest(configured!), now + ADMIN_SESSION_SECONDS * 1000),
        ]);
        const response = adminJson({ authenticated: true });
        response.headers.set('Set-Cookie', sessionCookie(env, token, ADMIN_SESSION_SECONDS));
        return response;
    } catch { return adminJson({ error: 'Sign-in service is temporarily unavailable' }, 503); }
}
