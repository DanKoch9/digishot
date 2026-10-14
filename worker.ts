/**
 * DigiShot Standalone Cloudflare Worker
 * File: worker.ts
 *
 * Compliant Implementation:
 * - Zero artificial queue inflation or fake offsets (BASE_VIP_NUMBER eliminated)
 * - Genuine subscriber tracking based on verified database records
 * - Truthful and transparent discount code disclosure (DROP20)
 * - Fully aligned with EU Directive 2005/29/EC and EU DSA Article 25
 *
 * Routes supported:
 * - OPTIONS *                  : CORS preflight
 * - POST    /api/waitlist      : Submit email & reserve VIP drop spot
 * - GET     /api/waitlist      : Retrieve waitlist stats or check ?email=
 * - GET     /api/waitlist/count: Lightweight genuine counter for live frontend badges
 * - GET     /health            : Health check
 */

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  DEFAULT_DISCOUNT_CODE?: string;
  CORS_ALLOW_ORIGIN?: string;
}

export interface WaitlistRecord {
  id: number;
  email: string;
  name: string | null;
  phone: string | null;
  variant: string;
  discount_code: string;
  vip_number: number;
  source: string;
  ip_country: string | null;
  created_at: string;
}

export interface WaitlistRequestBody {
  email?: string;
  name?: string;
  phone?: string;
  variant?: string;
  source?: string;
}

// =============================================================================
// CORS & Response Helpers
// =============================================================================

function getCorsHeaders(env?: Env): HeadersInit {
  return {
    'Access-Control-Allow-Origin': env?.CORS_ALLOW_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, Accept',
    'Access-Control-Max-Age': '86400',
  };
}

function getSecurityHeaders(): HeadersInit {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
}

function jsonResponse(data: unknown, status = 200, env?: Env, extraHeaders?: HeadersInit): Response {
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

function errorResponse(message: string, status = 400, details?: unknown, env?: Env, extraHeaders?: HeadersInit): Response {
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

// =============================================================================
// Validation & Sanitization Helpers
// =============================================================================

const EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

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
  const allowed = ['blush', 'sage', 'slate', 'classic', 'brown', 'noir', 'black', 'white', 'purple'];
  if (typeof variant === 'string') {
    const clean = variant.trim().toLowerCase();
    if (allowed.includes(clean)) return clean;
  }
  return 'blush';
}

// =============================================================================
// Route Handlers
// =============================================================================

/**
 * Handle POST /api/waitlist
 */
async function handleWaitlistSignup(request: Request, env: Env): Promise<Response> {
  let body: WaitlistRequestBody;
  try {
    const rawBody = await request.text();
    if (!rawBody || rawBody.trim() === '') {
      return errorResponse('Request body is empty. Expected JSON payload.', 400, null, env);
    }
    body = JSON.parse(rawBody);
  } catch {
    return errorResponse('Invalid JSON payload in request body', 400, null, env);
  }

  const email = sanitizeEmail(body.email);
  if (!email) {
    return errorResponse('A valid email address is required', 400, { field: 'email' }, env);
  }

  const name = sanitizeText(body.name, 100);
  const phone = sanitizeText(body.phone, 30);
  const variant = sanitizeVariant(body.variant);
  const discountCode = env.DEFAULT_DISCOUNT_CODE || 'DROP20';
  const source = sanitizeText(body.source, 50) || 'hero';

  const ipCountry =
    request.headers.get('cf-ipcountry') ||
    request.headers.get('CF-IPCountry') ||
    null;

  try {
    // 1. Check if email already registered
    const existing = await env.DB.prepare(
      `SELECT variant, discount_code, vip_number 
       FROM waitlist_signups 
       WHERE email = ? COLLATE NOCASE`
    )
      .bind(email)
      .first<WaitlistRecord>();

    if (existing) {
      return jsonResponse(
        {
          success: true,
          discount_code: existing.discount_code || 'DROP20',
          message: 'Už jsi na waitlistu! Potvrzení a kód jsme ti odeslali na e-mail.',
          alreadyRegistered: true,
          data: {
            variant: existing.variant,
            vip_number: existing.vip_number || 1,
            discountCode: existing.discount_code,
          },
        },
        200,
        env
      );
    }

    // 2. Insert record atomically with subquery for sequential vip_number
    const insertStmt = env.DB.prepare(
      `INSERT INTO waitlist_signups 
        (email, name, phone, variant, discount_code, vip_number, source, ip_country) 
       VALUES (
        ?, ?, ?, ?, ?, 
        (SELECT COALESCE(MAX(vip_number), 0) + 1 FROM waitlist_signups), 
        ?, ?
       )
       RETURNING id, variant, discount_code, vip_number, created_at`
    ).bind(
      email,
      name,
      phone,
      variant,
      discountCode,
      source,
      ipCountry
    );

    let insertedRecord: WaitlistRecord | null = null;
    try {
      insertedRecord = await insertStmt.first<WaitlistRecord>();
    } catch (dbErr: unknown) {
      const dbErrMsg = dbErr instanceof Error ? dbErr.message : String(dbErr);
      if (dbErrMsg.includes('UNIQUE constraint failed')) {
        const raceExisting = await env.DB.prepare(
          `SELECT variant, discount_code, vip_number 
           FROM waitlist_signups 
           WHERE email = ? COLLATE NOCASE`
        )
          .bind(email)
          .first<WaitlistRecord>();

        if (raceExisting) {
          return jsonResponse(
            {
              success: true,
              discount_code: raceExisting.discount_code || 'DROP20',
              message: 'Už jsi na waitlistu! Potvrzení a kód jsme ti odeslali na e-mail.',
              alreadyRegistered: true,
              data: {
                variant: raceExisting.variant,
                vip_number: raceExisting.vip_number || 1,
                discountCode: raceExisting.discount_code,
              },
            },
            200,
            env
          );
        }
      }
      throw dbErr;
    }

    const finalCreatedAt = insertedRecord?.created_at ?? new Date().toISOString();
    const finalVipNumber = insertedRecord?.vip_number ?? 1;

    return jsonResponse(
      {
        success: true,
        discount_code: discountCode,
        message: 'Úspěšně zařazeno na waitlist',
        alreadyRegistered: false,
        data: {
          variant,
          vip_number: finalVipNumber,
          discountCode,
          createdAt: finalCreatedAt,
        },
      },
      201,
      env
    );
  } catch (err: unknown) {
    console.error('[Worker Error]:', err);
    return errorResponse('Internal server error. Please try again later.', 500, undefined, env);
  }
}

/**
 * Handle GET /api/waitlist
 */
async function handleWaitlistGet(_request: Request, env: Env): Promise<Response> {
  const countResult = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM waitlist_signups`
  ).first<{ total: number }>();

  const totalSignups = countResult?.total ?? 0;

  return jsonResponse(
    {
      success: true,
      stats: {
        totalSignups,
        remainingSignups: Math.max(0, 75 - totalSignups),
        dropDate: '2026-11-15',
        discountCode: env.DEFAULT_DISCOUNT_CODE || 'DROP20',
        dropStatus: 'queue_active',
      },
    },
    200,
    env,
    { 'Cache-Control': 'public, max-age=10, s-maxage=15, stale-while-revalidate=30' }
  );
}

/**
 * Handle GET /api/waitlist/count
 * Honest, count-only endpoint reflecting genuine database records
 */
async function handleWaitlistCount(env: Env): Promise<Response> {
  const countResult = await env.DB.prepare(
    `SELECT COUNT(*) AS total FROM waitlist_signups`
  ).first<{ total: number }>();

  const total = countResult?.total ?? 0;

  return jsonResponse(
    {
      success: true,
      count: total,
      remaining: Math.max(0, 75 - total),
    },
    200,
    env,
    { 'Cache-Control': 'public, max-age=10, s-maxage=15, stale-while-revalidate=30' }
  );
}

// =============================================================================
// Main Worker Fetch Dispatcher
// =============================================================================

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    // 1. Handle CORS Preflight for any endpoint
    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: getCorsHeaders(env),
      });
    }

    // 2. Health check endpoint
    if (path === '/health' || path === '/api/health') {
      return jsonResponse({ status: 'ok', service: 'digishot-waitlist-api', timestamp: new Date().toISOString() }, 200, env);
    }

    // 3. API Routes
    if (path.startsWith('/api/')) {
      if (!env.DB) {
        return errorResponse('Cloudflare D1 binding "DB" is missing. Please bind DB in wrangler.toml.', 500, null, env);
      }

      try {
        if (path === '/api/waitlist') {
          if (method === 'POST') {
            return await handleWaitlistSignup(request, env);
          }
          if (method === 'GET') {
            return await handleWaitlistGet(request, env);
          }
          return errorResponse(`Method ${method} Not Allowed`, 405, null, env);
        }

        if (path === '/api/waitlist/count') {
          if (method === 'GET') {
            return await handleWaitlistCount(env);
          }
          return errorResponse(`Method ${method} Not Allowed`, 405, null, env);
        }

        return errorResponse(`Route not found: ${path}`, 404, null, env);
      } catch (err: unknown) {
        console.error('[Worker Error]:', err);
        return errorResponse('Internal server error. Please try again later.', 500, undefined, env);
      }
    }

    // 4. Static Asset Dispatcher (frontend site)
    if (env.ASSETS) {
      return await env.ASSETS.fetch(request);
    }

    return errorResponse(`Route not found: ${path}`, 404, null, env);
  },
};
