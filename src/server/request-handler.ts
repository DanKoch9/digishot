import { handleWaitlistRequest } from './routes/waitlist.ts';
import { checkNativeRateLimit, corsHeaders, getClientIp, isProduction } from './lib/security.ts';
import type { ServerEnv } from './env.ts';

function jsonResponse(data: unknown, status: number, env: ServerEnv, request: Request): Response {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'strict-origin-when-cross-origin',
            'Cache-Control': 'no-store',
            ...corsHeaders(request, env),
        },
    });
}

export async function handleRequest(request: Request, env: ServerEnv, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    if (path === '/api/waitlist') {
        return handleWaitlistRequest(request, env, ctx);
    }

    // Only the public widget key is exposed. Secrets never leave the Worker.
    if (path === '/api/waitlist/config' && method === 'GET') {
        try {
            const allowed = await checkNativeRateLimit(env.WAITLIST_GET_LIMITER,
                `get:${getClientIp(request, env)}`, env);
            if (!allowed) {
                const response = jsonResponse({ success: false, error: 'Too many requests' }, 429, env, request);
                response.headers.set('Retry-After', '60');
                return response;
            }
        } catch {
            return jsonResponse({ success: false, error: 'Verification is temporarily unavailable' }, 503, env, request);
        }
        if (!env.TURNSTILE_SITEKEY || (isProduction(env) && /^[123]x0+(?:AA|AB|BB|FF)$/.test(env.TURNSTILE_SITEKEY))) {
            return jsonResponse({ success: false, error: 'Verification is temporarily unavailable' }, 503, env, request);
        }
        return jsonResponse({ sitekey: env.TURNSTILE_SITEKEY }, 200, env, request);
    }

    // Health endpoints retain their existing method handling.
    if (path === '/health' || path === '/api/health') {
        return jsonResponse(
            {
                status: 'ok',
                service: 'digishot-waitlist-api',
                timestamp: new Date().toISOString(),
            },
            200,
            env,
            request
        );
    }

    if (path === '/api' || path.startsWith('/api/')) {
        return jsonResponse({ success: false, error: `Route not found: ${path}` }, 404, env, request);
    }

    // Cloudflare serves existing public/ files before invoking this handler.
    return new Response('Not Found', { status: 404 });
}
