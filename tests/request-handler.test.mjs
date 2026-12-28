import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/server/request-handler.ts';

const env = {
    ENVIRONMENT: 'local', TURNSTILE_SITEKEY: 'public-fixture-sitekey',
    DB: { prepare() { assert.fail('Routing must not query D1'); }, batch() { assert.fail('Routing must not bootstrap D1'); } },
};

test('admin email page rewrites /email internally and blocks public aliases before fetching assets', async () => {
    const requests = [];
    const adminEnv = { ...env, ENVIRONMENT: 'production', ASSETS: { async fetch(request) {
        requests.push(request);
        return new Response(request.method === 'HEAD' ? null : '<p>Email studio</p>', { headers: {
            'Content-Type': 'text/html', 'Content-Security-Policy': "frame-src https://challenges.cloudflare.com",
        } });
    } } };
    for (const method of ['GET', 'HEAD']) {
        const response = await handleRequest(new Request('https://admin.trydigishot.com/email', { method }), adminEnv);
        assert.equal(response.status, 200);
        assert.equal(new URL(requests.at(-1).url).pathname, '/admin/email');
        assert.equal(requests.at(-1).method, method);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        assert.match(response.headers.get('Content-Security-Policy'), /frame-src 'self'/);
    }
    for (const path of ['/', '/email/', '/email.html', '/admin/email', '/admin/email.html']) {
        const response = await handleRequest(new Request(`https://admin.trydigishot.com${path}`), adminEnv);
        assert.equal(response.status, 302, path);
        assert.equal(response.headers.get('Location'), '/email');
    }
    requests.length = 0;
    for (const host of ['trydigishot.com', 'www.trydigishot.com', 'dev.trydigishot.com', 'digishot.example.workers.dev']) {
        for (const path of ['/email', '/email/', '/email.html', '/admin/email', '/admin/email.html', '/admin/email.js']) {
            assert.equal((await handleRequest(new Request(`https://${host}${path}`), adminEnv)).status, 404, `${host}${path}`);
        }
    }
    assert.equal(requests.length, 0);
    const script = await handleRequest(new Request('https://admin.trydigishot.com/admin/email.js'), adminEnv);
    assert.equal(script.status, 200);
    assert.equal(new URL(requests[0].url).pathname, '/admin/email.js');
    assert.equal((await handleRequest(new Request('https://admin.trydigishot.com/api/waitlist'), adminEnv)).status, 404);
});

test('legacy shop URLs open Orders in the shared dashboard and retain environment isolation', async () => {
    const assets = { async fetch() { assert.fail('Legacy shop pages must redirect before reading assets'); } };
    for (const [environment, origin] of [['local', 'http://localhost:8787'], ['preview', 'https://dev.admin.trydigishot.com'], ['production', 'https://admin.trydigishot.com']]) {
        for (const path of ['/admin/shop', '/admin/shop/', '/admin/shop.html']) {
            for (const method of ['GET', 'HEAD']) {
                const response = await handleRequest(new Request(`${origin}${path}`, { method }), { ...env, ENVIRONMENT: environment, ASSETS: assets });
                assert.equal(response.status, 302);
                assert.equal(response.headers.get('Location'), '/email#orders');
                assert.equal(response.headers.get('Cache-Control'), 'no-store');
            }
            assert.equal((await handleRequest(new Request(`${origin}${path}`, { method: 'POST' }), { ...env, ENVIRONMENT: environment, ASSETS: assets })).status, 404);
        }
    }
    for (const [environment, origin] of [['production', 'https://dev.admin.trydigishot.com'], ['preview', 'https://admin.trydigishot.com'], ['preview', 'https://dev.trydigishot.com']]) {
        assert.equal((await handleRequest(new Request(`${origin}/admin/shop`), { ...env, ENVIRONMENT: environment, ASSETS: assets })).status, 404);
    }
});

test('health paths normalize trailing slashes and retain supported methods and response headers', async () => {
    for (const path of ['/health', '/health/', '/health///', '/api/health', '/api/health///']) {
        for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
            const response = await handleRequest(new Request(`http://localhost:8787${path}`, { method }), env);
            assert.equal(response.status, 200);
            const body = await response.json();
            assert.equal(body.status, 'ok');
            assert.equal(body.service, 'digishot-api');
            assert.ok(Number.isFinite(Date.parse(body.timestamp)));
            assert.equal(response.headers.get('Cache-Control'), 'no-store');
            assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
        }
    }
});

test('retired waitlist routes return 404', async () => {
    for (const path of ['/api/waitlist', '/api/waitlist/config///']) {
        for (const method of ['GET', 'POST', 'OPTIONS']) {
            const response = await handleRequest(new Request(`http://localhost:8787${path}`, { method }), env);
            assert.equal(response.status, 404);
            assert.equal(response.headers.get('Cache-Control'), 'no-store');
        }
    }
});

test('unknown API paths return JSON while other missing paths return an ordinary 404', async () => {
    for (const path of ['/api', '/api/', '/api/unknown///']) {
        const response = await handleRequest(new Request(`http://localhost:8787${path}`, {
            headers: { Origin: 'http://localhost:8787', Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' },
        }), env);
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), { success: false, error: `Route not found: ${path.replace(/\/+$/, '')}` });
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8787');
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
    for (const path of ['/missing', '/apiary', '/healthcheck']) {
        const response = await handleRequest(new Request(`http://localhost:8787${path}`), env);
        assert.equal(response.status, 404);
        assert.equal(await response.text(), 'Not Found');
        assert.match(response.headers.get('Content-Type'), /^text\/plain/);
    }
});

test('document CSP nonces are fresh, preserve the policy, and cannot pair with cached HTML', async () => {
    const assetRequests = [];
    const policy = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; script-src-attr 'none'; frame-ancestors 'none'";
    const assets = { async fetch(request) {
        assetRequests.push(request);
        return new Response('<!doctype html><p>Unchanged document</p>', { headers: {
            'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': policy,
            'ETag': 'old-document', 'Last-Modified': 'Mon, 19 Oct 2026 00:00:00 GMT', 'Cache-Control': 'public',
        } });
    } };
    const request = () => new Request('http://localhost:8787/', { headers: {
        'If-None-Match': 'old-document', 'If-Modified-Since': 'Mon, 19 Oct 2026 00:00:00 GMT',
    } });
    const one = await handleRequest(request(), { ...env, ASSETS: assets });
    const two = await handleRequest(request(), { ...env, ASSETS: assets });
    for (const response of [one, two]) {
        assert.equal(response.status, 200);
        assert.equal(await response.text(), '<!doctype html><p>Unchanged document</p>');
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        assert.equal(response.headers.get('ETag'), null);
        assert.equal(response.headers.get('Last-Modified'), null);
        const csp = response.headers.get('Content-Security-Policy');
        assert.match(csp, /'nonce-[A-Za-z0-9+/]{22}=='/);
        assert.equal(csp.replace(/script-src 'nonce-[^']+' /, 'script-src '), policy);
        assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    }
    assert.notEqual(one.headers.get('Content-Security-Policy'), two.headers.get('Content-Security-Policy'));
    for (const request of assetRequests) {
        assert.equal(request.headers.get('If-None-Match'), null);
        assert.equal(request.headers.get('If-Modified-Since'), null);
    }
});

test('every checkout document uses an uncached isolated policy without analytics or referrers', async () => {
    const assets = { async fetch() {
        return new Response('<!doctype html><form></form>', { headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'self'; script-src 'self' https://www.googletagmanager.com/gtag/js; connect-src https://www.google-analytics.com",
            'Cache-Control': 'public', 'Referrer-Policy': 'unsafe-url',
        } });
    } };
    for (const path of ['/order', '/order/', '/order/index.html']) {
        const response = await handleRequest(new Request(`http://localhost:8787${path}?email=private@example.com`), { ...env, ASSETS: assets });
        assert.equal(response.status, 200);
        const csp = response.headers.get('Content-Security-Policy');
        assert.match(csp, /script-src 'nonce-[^']+' 'self' https:\/\/challenges\.cloudflare\.com;/);
        assert.match(csp, /connect-src 'self' https:\/\/challenges\.cloudflare\.com;/);
        assert.match(csp, /img-src 'self' data:;/);
        assert.match(csp, /form-action 'self'; frame-ancestors 'none'/);
        assert.doesNotMatch(csp, /google|analytics|unsafe-eval/);
        assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
        assert.match(response.headers.get('Permissions-Policy'), /camera=\(\)/);
        assert.doesNotMatch(await response.text(), /private@example/);
    }
});

test('checkout redirects and errors also prevent caching and referrer disclosure', async () => {
    for (const status of [302, 404, 503]) {
        const assets = { async fetch() { return new Response(null, { status, headers: { Location: '/order/' } }); } };
        const response = await handleRequest(new Request('http://localhost:8787/order'), { ...env, ASSETS: assets });
        assert.equal(response.status, status);
        assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
});

test('configured preview and production checkouts allow Stripe wallets and keep return pages private', async () => {
    let assetUrl;
    const configured = { ...env, ENVIRONMENT: 'preview', ALLOWED_ORIGINS: 'https://dev.trydigishot.com', STRIPE_CHECKOUT_ENABLED: 'true',
        STRIPE_SECRET_KEY: 'sk_test_secret', VITE_STRIPE_PUBLISHABLE_KEY: 'pk_test_public', STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
        ASSETS: { async fetch(request) {
            assetUrl = request.url;
            if (new URL(request.url).pathname === '/.well-known/apple-developer-merchantid-domain-association') {
                return new Response('apple-domain-association', { headers: { 'Content-Type': 'text/plain' } });
            }
            return new Response('<html><head><meta name="referrer" content="no-referrer"></head><body></body></html>', { headers: {
                'Content-Type': 'text/html', 'Content-Security-Policy': "script-src 'self'", 'Content-Length': '88',
            } });
        } },
    };
    const dev = 'https://dev.trydigishot.com';
    const page = await handleRequest(new Request(dev + '/order/'), configured);
    const pageHtml = await page.text();
    assert.doesNotMatch(pageHtml, /js\.stripe\.com/);
    assert.match(pageHtml, /<meta name="referrer" content="strict-origin">/);
    assert.equal(page.headers.get('Referrer-Policy'), 'strict-origin');
    assert.equal(page.headers.get('Content-Length'), null);
    assert.match(page.headers.get('Content-Security-Policy'), /script-src [^;]*https:\/\/js\.stripe\.com[^;]*https:\/\/pay\.google\.com/);
    assert.match(page.headers.get('Content-Security-Policy'), /frame-src [^;]*https:\/\/hooks\.stripe\.com[^;]*https:\/\/pay\.google\.com/);
    assert.match(page.headers.get('Content-Security-Policy'), /worker-src 'self' blob: https:\/\/m\.stripe\.network/);
    assert.doesNotMatch(page.headers.get('Content-Security-Policy'), /analytics|googletagmanager/);
    const appleWellKnown = await handleRequest(new Request(dev + '/.well-known/apple-developer-merchantid-domain-association'), configured);
    assert.equal(appleWellKnown.status, 200);
    assert.equal(await appleWellKnown.text(), 'apple-domain-association');
    const returning = await handleRequest(new Request(dev + '/return?session_id=cs_test_private'), configured);
    assert.equal(assetUrl, dev + '/order/');
    assert.equal(returning.headers.get('Cache-Control'), 'no-store');
    assert.equal(returning.headers.get('Referrer-Policy'), 'no-referrer');
    assert.doesNotMatch(returning.headers.get('Content-Security-Policy'), /stripe\.com|pay\.google\.com/);
    assert.match(await returning.text(), /<meta name="referrer" content="no-referrer">/);
    const prodStripe = {
        ...configured, ENVIRONMENT: 'production', ALLOWED_ORIGINS: 'https://trydigishot.com',
        STRIPE_SECRET_KEY: 'sk_live_secret', VITE_STRIPE_PUBLISHABLE_KEY: 'pk_live_public',
    };
    const prodPage = await handleRequest(new Request('https://trydigishot.com/order/'), prodStripe);
    assert.equal(prodPage.headers.get('Referrer-Policy'), 'strict-origin');
    assert.match(await prodPage.text(), /<meta name="referrer" content="strict-origin">/);
    assert.equal(prodPage.headers.get('Content-Security-Policy')?.replace(/'nonce-[^']+'/g, ''),
        page.headers.get('Content-Security-Policy')?.replace(/'nonce-[^']+'/g, ''));
    const associationPath = '/.well-known/apple-developer-merchantid-domain-association';
    const prodAssociation = await handleRequest(new Request('https://trydigishot.com' + associationPath), prodStripe);
    assert.equal(prodAssociation.status, 200);
    assert.equal(await prodAssociation.text(), 'apple-domain-association');
    assert.equal((await handleRequest(new Request('https://other.example' + associationPath), prodStripe)).status, 404);
    for (const [url, settings] of [
        [dev + '/order/', { ...configured, STRIPE_SECRET_KEY: 'sk_live_invalid' }],
        ['https://trydigishot.com/order/', { ...configured, ENVIRONMENT: 'production' }],
        [dev + '/', configured],
    ]) {
        const response = await handleRequest(new Request(url), settings);
        assert.doesNotMatch(response.headers.get('Content-Security-Policy'), /stripe\.com/);
        assert.doesNotMatch(await response.text(), /stripe\.com/);
    }
    assert.equal((await handleRequest(new Request('https://trydigishot.com/return'), { ...configured, ENVIRONMENT: 'production' })).status, 404);
});

test('configured Packeta widget expands checkout CSP and geolocation only on approved checkout pages', async () => {
    const assets = { async fetch() {
        return new Response('<!doctype html><form></form>', { headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': "default-src 'self'; script-src 'self'",
        } });
    } };
    const configured = {
        ...env, ENVIRONMENT: 'production', ALLOWED_ORIGINS: 'https://trydigishot.com',
        PACKETA_API_KEY: '702e54adc2bbdef5', STRIPE_CHECKOUT_ENABLED: 'true',
        STRIPE_SECRET_KEY: 'sk_live_secret', VITE_STRIPE_PUBLISHABLE_KEY: 'pk_live_public',
        STRIPE_WEBHOOK_SECRET: 'whsec_fixture', ASSETS: assets,
    };
    const orderPage = await handleRequest(new Request('https://trydigishot.com/order/'), configured);
    const csp = orderPage.headers.get('Content-Security-Policy');
    assert.match(csp, /script-src [^;]*https:\/\/widget\.packeta\.com/);
    assert.match(csp, /frame-src [^;]*https:\/\/widget\.packeta\.com https:\/\/\*\.widget\.packeta\.com/);
    assert.match(csp, /connect-src [^;]*https:\/\/widget\.packeta\.com https:\/\/\*\.packeta\.com/);
    assert.match(csp, /img-src [^;]*https:\/\/widget\.packeta\.com https:\/\/\*\.packeta\.com/);
    assert.match(orderPage.headers.get('Permissions-Policy'), /geolocation=\(self "https:\/\/widget\.packeta\.com"\)/);

    const returning = await handleRequest(new Request('https://trydigishot.com/return'), configured);
    assert.doesNotMatch(returning.headers.get('Content-Security-Policy'), /packeta/);
    assert.match(returning.headers.get('Permissions-Policy'), /geolocation=\(\)/);

    const untrusted = await handleRequest(new Request('https://digishot.example.workers.dev/order/'), configured);
    assert.doesNotMatch(untrusted.headers.get('Content-Security-Policy'), /packeta/);
    assert.match(untrusted.headers.get('Permissions-Policy'), /geolocation=\(\)/);

    const invalidKey = await handleRequest(new Request('https://trydigishot.com/order/'), { ...configured, PACKETA_API_KEY: 'not-valid' });
    assert.doesNotMatch(invalidKey.headers.get('Content-Security-Policy'), /packeta/);
});
