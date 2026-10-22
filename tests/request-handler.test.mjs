import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRequest } from '../src/server/request-handler.ts';

const env = {
    ENVIRONMENT: 'local', TURNSTILE_SITEKEY: 'public-fixture-sitekey',
    DB: { prepare() { assert.fail('Routing must not query D1'); }, batch() { assert.fail('Routing must not bootstrap D1'); } },
};

test('health paths normalize trailing slashes and retain supported methods and response headers', async () => {
    for (const path of ['/health', '/health/', '/health///', '/api/health', '/api/health///']) {
        for (const method of ['GET', 'HEAD', 'POST', 'OPTIONS']) {
            const response = await handleRequest(new Request(`http://localhost:8787${path}`, { method }), env);
            assert.equal(response.status, 200);
            const body = await response.json();
            assert.equal(body.status, 'ok');
            assert.equal(body.service, 'digishot-waitlist-api');
            assert.ok(Number.isFinite(Date.parse(body.timestamp)));
            assert.equal(response.headers.get('Cache-Control'), 'no-store');
            assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
        }
    }
});

test('config exposes only its public sitekey, normalizes slashes and preserves unsupported-method 404s', async () => {
    for (const path of ['/api/waitlist/config', '/api/waitlist/config///']) {
        const response = await handleRequest(new Request(`http://localhost:8787${path}`), { ...env, TURNSTILE_SECRET: 'private-fixture-secret' });
        assert.deepEqual(await response.json(), { sitekey: 'public-fixture-sitekey' });
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        for (const method of ['HEAD', 'POST', 'OPTIONS', 'PUT', 'DELETE']) {
            assert.equal((await handleRequest(new Request(`http://localhost:8787${path}`, { method }), env)).status, 404);
        }
    }
});

test('waitlist unsupported methods remain 405 with CORS and no-store headers', async () => {
    for (const method of ['HEAD', 'PUT', 'DELETE', 'PATCH']) {
        const response = await handleRequest(new Request('http://localhost:8787/api/waitlist///', {
            method, headers: { Origin: 'http://localhost:8787' },
        }), env);
        assert.equal(response.status, 405);
        assert.deepEqual(await response.json(), { success: false, error: `Method ${method} Not Allowed` });
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8787');
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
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
    const request = () => new Request('http://localhost:8787/order/', { headers: {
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
