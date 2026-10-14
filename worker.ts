import {
  onRequest as handleWaitlistRequest,
  type Env,
  type ExecutionContext,
} from './functions/api/waitlist';

export type { Env };

/**
 * DigiShot Standalone Cloudflare Worker
 * File: worker.ts
 */

function getCorsHeaders(env?: Env): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': env?.CORS_ALLOW_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, Accept',
    'Access-Control-Max-Age': '86400',
  };
}

function jsonResponse(data: unknown, status = 200, env?: Env): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      ...getCorsHeaders(env),
    },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    // 1. Handle CORS Preflight
    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: getCorsHeaders(env),
      });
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
          env
      );
    }

    // 3. API Routes -> Routed exclusively through functions/api/waitlist.ts
    if (path.startsWith('/api/')) {
      if (path === '/api/waitlist' || path === '/api/waitlist/count') {
        return await handleWaitlistRequest({ request, env, ctx });
      }
      return jsonResponse({ success: false, error: `Route not found: ${path}` }, 404, env);
    }

    // 4. Static Asset Dispatcher (frontend site)
    if (env.ASSETS) {
      return await env.ASSETS.fetch(request);
    }

    return jsonResponse({ success: false, error: `Route not found: ${path}` }, 404, env);
  },
};