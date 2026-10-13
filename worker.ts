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
  discount_code?: string;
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

function jsonResponse(data: unknown, status = 200, env?: Env): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getCorsHeaders(env),
    },
  });
}

function errorResponse(message: string, status = 400, details?: unknown, env?: Env): Response {
  return jsonResponse(
    {
      success: false,
      error: message,
      ...(details ? { details } : {}),
    },
    status,
    env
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
  const discountCode = sanitizeText(body.discount_code, 20) || env.DEFAULT_DISCOUNT_CODE || 'DROP20';
  const source = sanitizeText(body.source, 50) || 'hero';

  const ipCountry =
    request.headers.get('cf-ipcountry') ||
    request.headers.get('CF-IPCountry') ||
    null;

  try {
    // 1. Check if email already registered
    const existing = await env.DB.prepare(
      `SELECT id, email, name, phone, variant, discount_code, vip_number, source, ip_country, created_at 
       FROM waitlist_signups 
       WHERE email = ? COLLATE NOCASE`
    )
      .bind(email)
      .first<WaitlistRecord>();

    if (existing) {
      if ((!existing.name && name) || (!existing.phone && phone)) {
        await env.DB.prepare(
          `UPDATE waitlist_signups 
           SET name = COALESCE(?, name), 
               phone = COALESCE(?, phone),
               variant = COALESCE(?, variant)
           WHERE id = ?`
        )
          .bind(name, phone, variant, existing.id)
          .run();
      }

      return jsonResponse(
        {
          success: true,
          discount_code: existing.discount_code || 'DROP20',
          message: 'Už jsi na waitlistu! Potvrzení a kód jsme ti odeslali na e-mail.',
          alreadyRegistered: true,
          data: {
            id: existing.id,
            email: existing.email,
            name: name || existing.name,
            phone: phone || existing.phone,
            variant: variant || existing.variant,
            vip_number: existing.vip_number || 1,
            discountCode: existing.discount_code,
            createdAt: existing.created_at,
          },
        },
        200,
        env
      );
    }

    // 2. Genuine sequential signup counter without artificial offsets
    const countRow = await env.DB.prepare(
      `SELECT COUNT(*) AS total FROM waitlist_signups`
    ).first<{ total: number }>();

    const totalCount = countRow?.total ?? 0;
    const genuineOrderNumber = totalCount + 1;

    // 3. Insert record using prepared statements
    const insertStmt = env.DB.prepare(
      `INSERT INTO waitlist_signups 
        (email, name, phone, variant, discount_code, vip_number, source, ip_country) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING id, email, name, phone, variant, discount_code, vip_number, source, ip_country, created_at`
    ).bind(
      email,
      name,
      phone,
      variant,
      discountCode,
      genuineOrderNumber,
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
          `SELECT id, email, name, variant, discount_code, vip_number, created_at 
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
                id: raceExisting.id,
                email: raceExisting.email,
                name: raceExisting.name,
                variant: raceExisting.variant,
                vip_number: raceExisting.vip_number || 1,
                discountCode: raceExisting.discount_code,
                createdAt: raceExisting.created_at,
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
    const finalVipNumber = insertedRecord?.vip_number ?? genuineOrderNumber;

    return jsonResponse(
      {
        success: true,
        discount_code: discountCode,
        message: 'Úspěšně zařazeno na waitlist',
        alreadyRegistered: false,
        data: {
          id: insertedRecord?.id,
          email,
          name,
          variant,
          vip_number: finalVipNumber,
          discountCode,
          source,
          ipCountry,
          createdAt: finalCreatedAt,
        },
      },
      201,
      env
    );
  } catch (err: unknown) {
    const errorDetails = err instanceof Error ? err.message : 'Database query failed';
    return errorResponse('Failed to register for waitlist', 500, errorDetails, env);
  }
}

/**
 * Handle GET /api/waitlist
 */
async function handleWaitlistGet(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const emailParam = url.searchParams.get('email');

  if (emailParam) {
    const sanitized = sanitizeEmail(emailParam);
    if (!sanitized) {
      return errorResponse('Invalid email address format', 400, null, env);
    }

    const user = await env.DB.prepare(
      `SELECT id, email, name, variant, discount_code, vip_number, created_at 
       FROM waitlist_signups 
       WHERE email = ? COLLATE NOCASE`
    )
      .bind(sanitized)
      .first<WaitlistRecord>();

    if (!user) {
      return jsonResponse(
        {
          success: true,
          registered: false,
          message: 'Email nebyl nalezen na waitlistu',
        },
        200,
        env
      );
    }

    return jsonResponse(
      {
        success: true,
        registered: true,
        discount_code: user.discount_code || 'DROP20',
        message: 'Úspěšně zařazeno na waitlist',
        data: {
          email: user.email,
          name: user.name,
          variant: user.variant,
          vip_number: user.vip_number,
          discountCode: user.discount_code,
          createdAt: user.created_at,
        },
      },
      200,
      env
    );
  }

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
        dropDate: '2025-04-15',
        discountCode: env.DEFAULT_DISCOUNT_CODE || 'DROP20',
        dropStatus: 'queue_active',
      },
    },
    200,
    env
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
    env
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
        const errorMsg = err instanceof Error ? err.message : 'Unhandled server error';
        return errorResponse(errorMsg, 500, null, env);
      }
    }

    // 4. Static Asset Dispatcher (frontend site)
    if (env.ASSETS) {
      return await env.ASSETS.fetch(request);
    }

    return errorResponse(`Route not found: ${path}`, 404, null, env);
  },
};
