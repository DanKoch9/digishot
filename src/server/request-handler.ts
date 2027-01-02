import { corsHeaders, hasApprovedRequestHost } from './lib/security.ts';
import type { ServerEnv } from './env.ts';
import { ADMIN_ORIGIN, DEV_ADMIN_ORIGIN, hasAdminRequestHost } from './lib/admin.ts';
import { handleCampaignUnsubscribe } from './lib/campaign-delivery.ts';
import { handleCampaignRequest } from './routes/campaigns.ts';
import { handleOrderRequest } from './routes/orders.ts';
import { handleStripeWebhook, stripeCheckoutConfigured } from './routes/stripe.ts';
import { handleAdminAuth } from './routes/admin-auth.ts';
import { handleShopAdmin } from './routes/shop-admin.ts';
import { packetaWidgetConfigured } from './lib/shop.ts';

const DOCUMENT_PATHS = new Set([
    '/', '/index.html', '/privacy', '/privacy.html', '/privacy/',
    '/terms', '/terms.html', '/terms/',
    '/landing', '/landing/', '/landing/index.html', '/order', '/order/', '/order/index.html',
    '/return', '/return/',
]);

function checkoutCsp(stripe: boolean, wallets = false, packeta = false) {
    const js = stripe ? ' https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com' : '';
    const link = stripe ? ' https://link.com https://*.link.com' : '';
    const walletJs = wallets ? ' https://pay.google.com https://applepay.cdn-apple.com' : '';
    const walletConnect = wallets
        ? ' https://pay.google.com https://applepay.cdn-apple.com https://merchant-ui-api.stripe.com https://r.stripe.com https://m.stripe.network'
        : '';
    const packetaJs = packeta ? ' https://widget.packeta.com' : '';
    const packetaStyle = packeta ? ' https://widget.packeta.com' : '';
    const packetaData = packeta ? ' https://widget.packeta.com https://*.packeta.com' : '';
    const packetaFrame = packeta ? ' https://widget.packeta.com https://*.widget.packeta.com' : '';
    return [
        "default-src 'self'", `script-src 'self' https://challenges.cloudflare.com${js}${walletJs}${packetaJs}`, "script-src-attr 'none'",
        `style-src 'self' 'unsafe-inline'${packetaStyle}`, "font-src 'self'",
        `img-src 'self' data:${stripe ? ' https://*.stripe.com https://*.link.com' : ''}${wallets ? ' https://pay.google.com https://*.gstatic.com https://applepay.cdn-apple.com' : ''}${packetaData}`,
        `connect-src 'self' https://challenges.cloudflare.com${stripe ? ' https://api.stripe.com https://checkout.stripe.com' + link : ''}${walletConnect}${packetaData}`,
        `frame-src https://challenges.cloudflare.com${js}${stripe ? ' https://hooks.stripe.com' + link : ''}${wallets ? ' https://pay.google.com https://applepay.cdn-apple.com https://m.stripe.network' : ''}${packetaFrame}`,
        ...(wallets ? ["worker-src 'self' blob: https://m.stripe.network"] : []),
        "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
    ].join('; ');
}

async function serveDocument(request: Request, env: ServerEnv): Promise<Response> {
    // A fresh nonce must accompany a fresh document. Do not return a 304 that
    // would pair a cached document with a new CSP nonce in the browser.
    const requestHeaders = new Headers(request.headers);
    requestHeaders.delete('If-None-Match');
    requestHeaders.delete('If-Modified-Since');
    const url = new URL(request.url);
    const returning = url.pathname === '/return' || url.pathname === '/return/';
    const approvedHost = hasApprovedRequestHost(request, env);
    const stripeAvailable = approvedHost && stripeCheckoutConfigured(env);
    if (returning && !stripeAvailable) return new Response('Not Found', { status: 404 });
    const checkout = returning || url.pathname === '/order' || url.pathname.startsWith('/order/');
    const stripe = checkout && !returning && stripeAvailable;
    const stripeWallets = stripe && (env.ENVIRONMENT === 'preview' || env.ENVIRONMENT === 'production');
    const packeta = checkout && !returning && approvedHost && packetaWidgetConfigured(env);
    const assetRequest = returning ? new Request(new URL('/order/', url), request) : request;
    const response = await env.ASSETS.fetch(new Request(assetRequest, { headers: requestHeaders }));
    const headers = new Headers(response.headers);
    if (checkout) {
        headers.set('Content-Security-Policy', checkoutCsp(stripe, stripeWallets, packeta));
        headers.set('Cache-Control', 'no-store');
        headers.set('Referrer-Policy', stripeWallets ? 'strict-origin' : 'no-referrer');
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('X-Frame-Options', 'DENY');
        headers.set('Permissions-Policy', `camera=(), microphone=(), geolocation=${packeta ? '(self "https://widget.packeta.com")' : '()'}, browsing-topics=()${stripe ? '' : ', payment=()'}`);
    }
    if (response.status !== 200 || !response.headers.get('Content-Type')?.startsWith('text/html')) {
        return checkout ? new Response(response.body, { status: response.status, headers }) : response;
    }

    const policy = headers.get('Content-Security-Policy');
    if (!policy || !/(^|;)\s*script-src\s/.test(policy)) {
        return new Response('Service temporarily unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    headers.set('Content-Security-Policy', policy.replace(/(^|;)\s*script-src\s+/, `$1 script-src 'nonce-${nonce}' `));
    headers.set('Cache-Control', 'no-store');
    headers.delete('ETag');
    headers.delete('Last-Modified');
    // Cloudflare reads this origin response's nonce and attaches it to its
    // JavaScript Detections bootstrap. Existing external scripts keep their CSP.
    if (stripeWallets && request.method !== 'HEAD') {
        headers.delete('Content-Length');
        const html = (await response.text()).replace('<meta name="referrer" content="no-referrer">', '<meta name="referrer" content="strict-origin">');
        return new Response(html, { status: response.status, headers });
    }
    return new Response(response.body, { status: response.status, headers });
}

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

    if (path === '/api/email/unsubscribe') return handleCampaignUnsubscribe(request, env);

    if (path.startsWith('/api/admin/auth/')) return handleAdminAuth(request, env);

    if (path.startsWith('/api/admin/shop/')) return handleShopAdmin(request, env, ctx);
    if (path === '/api/stripe/webhook') return handleStripeWebhook(request, env, ctx);
    if (path === '/api/create-checkout-session' || path === '/api/orders' || path.startsWith('/api/orders/')
        || path === '/api/shop/config' || path === '/api/shop/discount') {
        return handleOrderRequest(request, env, ctx);
    }

    if (path === '/api/admin/emails' || path.startsWith('/api/admin/emails/')) {
        return handleCampaignRequest(request, env);
    }

    const emailPage = path === '/email' || path === '/email.html' || path === '/admin/email' || path === '/admin/email.html';
    const shopPage = path === '/admin/shop' || path === '/admin/shop.html';
    if (emailPage || path.startsWith('/admin/')) {
        if (!hasAdminRequestHost(request, env) || !['GET', 'HEAD'].includes(method) || !env.ASSETS) {
            return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
        }
        if (shopPage) {
            return new Response(null, { status: 302, headers: { Location: '/email#orders', 'Cache-Control': 'no-store' } });
        }
        if (emailPage && url.pathname !== '/email') {
            return new Response(null, { status: 302, headers: { Location: '/email', 'Cache-Control': 'no-store' } });
        }
        const assetUrl = new URL(request.url);
        if (emailPage) assetUrl.pathname = '/admin/email';
        const asset = await env.ASSETS.fetch(new Request(assetUrl, request));
        const headers = new Headers(asset.headers);
        headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
        headers.set('Cache-Control', 'no-store');
        headers.set('X-Robots-Tag', 'noindex, nofollow');
        return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
    }

    if (url.origin === ADMIN_ORIGIN || url.origin === DEV_ADMIN_ORIGIN) {
        if (hasAdminRequestHost(request, env) && url.pathname === '/' && ['GET', 'HEAD'].includes(method)) {
            return new Response(null, { status: 302, headers: { Location: '/email', 'Cache-Control': 'no-store' } });
        }
        return new Response('Not Found', { status: 404 });
    }

    // Health endpoints retain their existing method handling.
    if (path === '/health' || path === '/api/health') {
        return jsonResponse(
            {
                status: 'ok',
                service: 'digishot-api',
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

    if (url.pathname === '/.well-known/apple-developer-merchantid-domain-association') {
        if ((env.ENVIRONMENT !== 'preview' && env.ENVIRONMENT !== 'production')
            || !hasApprovedRequestHost(request, env) || !['GET', 'HEAD'].includes(method) || !env.ASSETS) {
            return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
        }
        return env.ASSETS.fetch(request);
    }

    if ((method === 'GET' || method === 'HEAD') && DOCUMENT_PATHS.has(url.pathname) && env.ASSETS) {
        return serveDocument(request, env);
    }

    // Other existing files retain asset-first routing without a Worker hop.
    return new Response('Not Found', { status: 404 });
}
