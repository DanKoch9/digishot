import {
  onRequest as handleWaitlistRequest,
  type Env,
  type ExecutionContext,
} from './functions/api/waitlist.ts';
import { processDueConfirmations } from './functions/lib/confirmations.ts';
import { checkNativeRateLimit, corsHeaders, getClientIp, isProduction } from './functions/lib/security.ts';

export type { Env };

/**
 * DigiShot Standalone Cloudflare Worker
 * File: worker.ts
 */

function jsonResponse(data: unknown, status: number, env: Env, request: Request): Response {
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

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    if (path === '/api/waitlist') {
      return handleWaitlistRequest({ request, env, ctx });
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

    // 2. Health check endpoint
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

    // 3. API Routes -> Routed exclusively through functions/api/waitlist.ts
    if (path.startsWith('/api/')) {
      return jsonResponse({ success: false, error: `Route not found: ${path}` }, 404, env, request);
    }

    // 4. Static Asset Dispatcher (frontend site)
    if (env.ASSETS) {
      return await env.ASSETS.fetch(request);
    }

    return jsonResponse({ success: false, error: `Route not found: ${path}` }, 404, env, request);
  },

  scheduled(_controller: unknown, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(processDueConfirmations(env).catch(() => {
      console.error(JSON.stringify({ event: 'confirmation_schedule_failed', code: 'PROCESSOR_ERROR' }));
    }));
  },
};
