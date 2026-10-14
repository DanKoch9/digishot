/**
 * DigiShot Drop Waitlist - Cloudflare Pages Functions API
 * Route: /api/waitlist
 *
 * Compliant Implementation:
 * - Zero artificial queue inflation or fake offsets (BASE_VIP_NUMBER eliminated)
 * - Genuine subscriber tracking based on verified database records
 * - Truthful and transparent discount code disclosure (DROP20)
 * - Fully aligned with EU Directive 2005/29/EC and EU DSA Article 25
 * - Protected by Cloudflare Native Edge Rate Limiting (D1 Shield)
 *
 * Supported Methods:
 * - OPTIONS: CORS preflight
 * - GET: Fetch public waitlist stats or check status by ?email=
 * - POST: Submit waitlist registration with D1 persistence
 */

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  DB: D1Database;
  DEFAULT_DISCOUNT_CODE?: string;
  CORS_ALLOW_ORIGIN?: string;
  // Cloudflare Native Rate Limiting Bindings
  WAITLIST_POST_LIMITER?: RateLimitBinding;
  WAITLIST_GET_LIMITER?: RateLimitBinding;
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
// Helper Functions: CORS, Rate Limiting & JSON Responses
// =============================================================================

function getCorsHeaders(env?: Env): HeadersInit {
  return {
    'Access-Control-Allow-Origin': env?.CORS_ALLOW_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, Accept',
    'Access-Control-Max-Age': '86400',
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

/**
 * Extracts the true client IP from Cloudflare headers (with local dev fallback)
 */
function getClientIp(request: Request): string {
  return (
      request.headers.get('cf-connecting-ip') ||
      request.headers.get('CF-Connecting-IP') ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      '127.0.0.1'
  );
}

// =============================================================================
// Sanitization & Validation Helpers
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
// Handlers
// =============================================================================

/**
 * Handle OPTIONS Preflight Requests
 */
export async function onRequestOptions(context: { env: Env }): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(context.env),
  });
}

/**
 * Handle GET Requests
 * 1. GET /api/waitlist?email=user@example.com -> Check single user VIP status
 * 2. GET /api/waitlist -> Return genuine waitlist stats without artificial offsets
 */
export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;

  if (!env.DB) {
    return errorResponse('Database connection not configured (env.DB is missing)', 500, null, env);
  }

  try {
    const url = new URL(request.url);
    const emailParam = url.searchParams.get('email');
    const clientIp = getClientIp(request);

    // Scenario 1: Lookup specific email (Protected by strict rate limiter to prevent email enumeration)
    if (emailParam) {
      if (env.WAITLIST_POST_LIMITER) {
        const { success } = await env.WAITLIST_POST_LIMITER.limit({
          key: `get-email:${clientIp}`,
        });
        if (!success) {
          return errorResponse(
              'Příliš mnoho požadavků. Zkuste to prosím znovu za minutu.',
              429,
              null,
              env,
              { 'Retry-After': '60' }
          );
        }
      }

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
              discountCode: user.discount_code,
              createdAt: user.created_at,
            },
          },
          200,
          env
      );
    }

    // Scenario 2: Public counter endpoint
    if (url.pathname.replace(/\/+$/, '') === '/api/waitlist/count') {
      if (env.WAITLIST_GET_LIMITER) {
        const { success } = await env.WAITLIST_GET_LIMITER.limit({
          key: `get-count:${clientIp}`,
        });
        if (!success) {
          return errorResponse(
              'Příliš mnoho požadavků. Zkuste to prosím znovu za chvíli.',
              429,
              null,
              env,
              { 'Retry-After': '60' }
          );
        }
      }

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

    // Scenario 3: Public queue & countdown statistics
    if (env.WAITLIST_GET_LIMITER) {
      const { success } = await env.WAITLIST_GET_LIMITER.limit({
        key: `get-stats:${clientIp}`,
      });
      if (!success) {
        return errorResponse(
            'Příliš mnoho požadavků. Zkuste to prosím znovu za chvíli.',
            429,
            null,
            env,
            { 'Retry-After': '60' }
        );
      }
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
            dropDate: '2025-04-15',
            discountCode: env.DEFAULT_DISCOUNT_CODE || 'DROP20',
            dropStatus: 'queue_active',
          },
        },
        200,
        env,
        // Cache public stats at Cloudflare Edge for 15s to prevent D1 COUNT(*) floods on traffic spikes
        { 'Cache-Control': 'public, max-age=15, s-maxage=15' }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    return errorResponse(message, 500, null, env);
  }
}

/**
 * Handle POST Requests
 * Creates a new waitlist signup with genuine sequential storage, transparent discount code,
 * and zero deceptive queue inflation.
 */
export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;

  if (!env.DB) {
    return errorResponse('Database connection not configured (env.DB is missing)', 500, null, env);
  }

  // 0. Edge Rate Limit Check (Executes in-memory BEFORE parsing body or touching D1)
  const clientIp = getClientIp(request);
  if (env.WAITLIST_POST_LIMITER) {
    const { success } = await env.WAITLIST_POST_LIMITER.limit({
      key: `post-waitlist:${clientIp}`,
    });
    if (!success) {
      return errorResponse(
          'Příliš mnoho pokusů o registraci. Zkuste to prosím znovu za minutu.',
          429,
          null,
          env,
          { 'Retry-After': '60' }
      );
    }
  }

  // 1. Parse JSON Request Body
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

  // 2. Validate & Sanitize Input
  const email = sanitizeEmail(body.email);
  if (!email) {
    return errorResponse('A valid email address is required', 400, { field: 'email' }, env);
  }

  const name = sanitizeText(body.name, 100);
  const phone = sanitizeText(body.phone, 30);
  const variant = sanitizeVariant(body.variant);
  const discountCode = sanitizeText(body.discount_code, 20) || env.DEFAULT_DISCOUNT_CODE || 'DROP20';
  const source = sanitizeText(body.source, 50) || 'hero';

  // Extract Geographic metadata from Cloudflare Headers
  const ipCountry =
      request.headers.get('cf-ipcountry') ||
      request.headers.get('CF-IPCountry') ||
      null;

  try {
    // 3. Graceful Duplicate Handling: Check if email already registered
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
              discountCode: existing.discount_code,
              createdAt: existing.created_at,
            },
          },
          200,
          env
      );
    }

    // 4. Atomic Insert + Genuine Sequential Signup Order in a SINGLE D1 query
    // Eliminates the separate SELECT COUNT(*) round-trip and prevents duplicate vip_numbers on concurrent requests
    const insertStmt = env.DB.prepare(
        `INSERT INTO waitlist_signups
         (email, name, phone, variant, discount_code, vip_number, source, ip_country)
         VALUES (
                  ?, ?, ?, ?, ?,
                  (SELECT COUNT(*) + 1 FROM waitlist_signups),
                  ?, ?
                )
           RETURNING id, email, name, phone, variant, discount_code, vip_number, source, ip_country, created_at`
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
      // Race condition check: If another concurrent request inserted the same email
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
            vip_number: insertedRecord?.vip_number ?? 1,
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
    const errorDetails = err instanceof Error ? err.message : 'Database error occurred';
    return errorResponse('Failed to register for waitlist', 500, errorDetails, env);
  }
}

/**
 * Universal router for environments where `onRequest` is invoked directly
 */
export async function onRequest(context: { request: Request; env: Env }): Promise<Response> {
  const method = context.request.method.toUpperCase();
  if (method === 'OPTIONS') return onRequestOptions(context);
  if (method === 'GET') return onRequestGet(context);
  if (method === 'POST') return onRequestPost(context);

  return errorResponse(`Method ${method} Not Allowed`, 405, null, context.env);
}

export default {
  fetch: (request: Request, env: Env) => onRequest({ request, env }),
};
