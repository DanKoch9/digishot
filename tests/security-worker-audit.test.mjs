/**
 * Bounded local Worker pentest, 2026-10-19.
 * Run explicitly: node --test tests/security-worker-audit.test.mjs
 *
 * Loads the actual entrypoint, D1, SQLite-backed Durable Objects and native
 * rate-limit bindings in workerd. Only outbound Siteverify is intercepted.
 * Source-IP headers represent trusted edge input in this local fixture; this
 * does not claim remote clients can spoof Cloudflare's production IP header.
 * No real network challenges, email deliveries or production data are used.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { BOOTSTRAP_STATEMENTS } from '../src/server/lib/schema.ts';
import { workerModules } from './helpers/worker-modules.mjs';

test('bounded adversarial requests against the actual Worker runtime', { timeout: 60_000 }, async t => {
    const verificationCalls = [];
    const consumedTokens = new Set();
    const mf = new Miniflare(convertV4MiniflareOptions({
        workers: [{
            modules: workerModules(),
            compatibilityDate: '2025-02-04',
            compatibilityFlags: ['nodejs_compat'],
            bindings: {
                ENVIRONMENT: 'production',
                ALLOWED_ORIGINS: 'https://trydigishot.com,https://www.trydigishot.com',
                TURNSTILE_HOSTNAMES: 'trydigishot.com,www.trydigishot.com',
                TURNSTILE_SECRET: 'runtime-audit-fixture-secret',
                TURNSTILE_SITEKEY: 'runtime-audit-fixture-sitekey',
                CONFIRMATION_SENDING_ENABLED: 'false',
            },
            d1Databases: ['DB'],
            durableObjects: {
                WAITLIST_RATE_LIMITER: { className: 'WaitlistRateLimiter', useSQLite: true },
            },
            ratelimits: {
                WAITLIST_POST_LIMITER: { namespace_id: '91001', simple: { limit: 5, period: 60 } },
                WAITLIST_GET_LIMITER: { namespace_id: '91002', simple: { limit: 30, period: 60 } },
            },
            outboundService: async request => {
                assert.equal(request.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
                assert.equal(request.method, 'POST');
                const form = await request.formData();
                assert.equal(form.get('secret'), 'runtime-audit-fixture-secret');
                const token = form.get('response');
                verificationCalls.push({ token, ip: form.get('remoteip') });
                if (consumedTokens.has(token)) {
                    return Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] });
                }
                consumedTokens.add(token);
                return Response.json({ success: true, action: 'waitlist_signup', hostname: 'trydigishot.com' });
            },
        }],
    }));
    t.after(() => mf.dispose());
    const db = await mf.getD1Database('DB');
    await db.batch(BOOTSTRAP_STATEMENTS.map(sql => db.prepare(sql)));

    let serial = 0;
    function options({ method = 'POST', origin = 'https://trydigishot.com', contentType = 'application/json',
        ip = '2001:db8:1::1', body, raw, headers = {} } = {}) {
        const number = ++serial;
        const requestHeaders = {
            'CF-Connecting-IP': ip,
            ...(origin === null ? {} : { Origin: origin }),
            ...(contentType === null ? {} : { 'Content-Type': contentType }),
            ...headers,
        };
        return {
            method,
            headers: requestHeaders,
            ...(['GET', 'HEAD'].includes(method) ? {} : {
                body: raw === undefined ? JSON.stringify({
                    email: `runtime-audit-${number}@example.com`,
                    'cf-turnstile-response': `solved-runtime-fixture-${number}`,
                    ...body,
                }) : raw,
            }),
        };
    }
    const rowCount = async () => (await db.prepare('SELECT COUNT(*) AS total FROM waitlist_signups').first()).total;
    async function rejected(label, expectedStatus, init, path = '/api/waitlist') {
        const callsBefore = verificationCalls.length;
        const rowsBefore = await rowCount();
        const response = await mf.dispatchFetch(`https://trydigishot.com${path}`, options(init));
        assert.equal(response.status, expectedStatus, label);
        assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff', label);
        assert.match(response.headers.get('Content-Type'), /^application\/json\b/, label);
        assert.equal(response.headers.get('Cache-Control'), 'no-store', label);
        if (init.method !== 'HEAD') assert.equal((await response.json()).success, false, label);
        else assert.equal(await response.text(), '', label);
        assert.equal(verificationCalls.length, callsBefore, `${label}: rejected before Siteverify`);
        assert.equal(await rowCount(), rowsBefore, `${label}: no signup write`);
    }

    await t.test('nine disallowed origins cannot reach Siteverify or D1 writes', async () => {
        const origins = [
            null, 'null', 'https://trydigishot.com.attacker.example', 'https://attacker.trydigishot.com',
            'http://trydigishot.com', 'https://trydigishot.com:8443', 'https://trydigishot.com/',
            'https://trydigishot.com@attacker.example', 'https://trydigishot.com, https://attacker.example',
        ];
        for (const [index, origin] of origins.entries()) {
            await rejected(`origin ${index}`, 403, { origin, ip: `2001:db8:2::${index + 1}` });
        }
    });

    await t.test('twenty malformed bodies and invalid field types fail before Siteverify', async () => {
        const cases = [
            ['empty', { raw: '' }], ['whitespace', { raw: '   ' }], ['truncated JSON', { raw: '{' }],
            ['null', { raw: 'null' }], ['array', { raw: '[]' }], ['number', { raw: '42' }],
            ['boolean', { raw: 'true' }], ['string', { raw: '"value"' }],
            ['missing email', { body: { email: undefined } }], ['email null', { body: { email: null } }],
            ['email array', { body: { email: ['victim@example.com'] } }], ['email object', { body: { email: {} } }],
            ['email number', { body: { email: 17 } }], ['header injection', { body: { email: 'a\r\nBcc: victim@example.com' } }],
            ['SQL syntax as email', { body: { email: "' OR 1=1 --" } }],
            ['missing token', { body: { 'cf-turnstile-response': undefined } }],
            ['token null', { body: { 'cf-turnstile-response': null } }],
            ['token object', { body: { 'cf-turnstile-response': {} } }],
            ['token array', { body: { 'cf-turnstile-response': ['token'] } }],
            ['oversized token', { body: { 'cf-turnstile-response': 'x'.repeat(2049) } }],
        ];
        for (const [index, [label, init]] of cases.entries()) {
            await rejected(label, 400, { ...init, ip: `2001:db8:3::${index + 1}` });
        }
    });

    await t.test('five unsupported media types fail before Siteverify', async () => {
        const types = [null, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', 'application/json-patch+json'];
        for (const [index, contentType] of types.entries()) {
            await rejected(`content type ${index}`, 415, { contentType, ip: `2001:db8:4::${index + 1}` });
        }
    });

    await t.test('oversized byte bodies and a chunked stream fail before Siteverify', async () => {
        for (const [index, raw] of ['x'.repeat(4097), JSON.stringify({ email: 'a@example.com', extra: 'ě'.repeat(2100) })].entries()) {
            await rejected(`oversized body ${index}`, 413, { raw, ip: `2001:db8:5::${index + 1}` });
        }
        const stream = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('x'.repeat(3000)));
                controller.enqueue(new TextEncoder().encode('x'.repeat(1500)));
                controller.close();
            },
        });
        const callsBefore = verificationCalls.length;
        const response = await mf.dispatchFetch('https://trydigishot.com/api/waitlist', {
            ...options({ raw: '', ip: '2001:db8:5::3' }), body: stream, duplex: 'half',
        });
        assert.equal(response.status, 413);
        assert.equal(verificationCalls.length, callsBefore);
        assert.equal(await rowCount(), 0);
        await response.arrayBuffer();
    });

    await t.test('lying Content-Length is rejected by the HTTP transport if it cannot reach the Worker', async t => {
        const callsBefore = verificationCalls.length;
        try {
            const response = await mf.dispatchFetch('https://trydigishot.com/api/waitlist', options({
                ip: '2001:db8:6::1', raw: 'x'.repeat(4097), headers: { 'Content-Length': '1' },
            }));
            assert.ok([400, 413].includes(response.status), `unexpected status ${response.status}`);
            await response.arrayBuffer();
            t.diagnostic(`The runtime/transport rejected the request with HTTP ${response.status}.`);
        } catch (error) {
            const chain = [];
            for (let current = error; current; current = current.cause) chain.push(`${current.code || ''} ${current.message || ''}`);
            assert.match(chain.join(' '), /content.?length|UND_ERR_REQ_CONTENT_LENGTH_MISMATCH/i);
            t.diagnostic('HTTP client rejected mismatched Content-Length before Worker dispatch; not counted as app parser coverage.');
        }
        assert.equal(verificationCalls.length, callsBefore);
        assert.equal(await rowCount(), 0);
    });

    await t.test('four unsupported methods and four hostile API paths stay JSON and nosniff', async () => {
        for (const [index, method] of ['PUT', 'DELETE', 'PATCH', 'HEAD'].entries()) {
            await rejected(method, 405, { method, ip: `2001:db8:7::${index + 1}` });
        }
        const paths = [
            '/api/%3Cscript%3Ealert(1)%3C/script%3E', '/api/%22%3E%3Cimg%20src=x%20onerror=alert(1)%3E',
            '/api/%0d%0aX-Injected:yes', '/api/../../api/%27%20OR%201=1--',
        ];
        for (const [index, path] of paths.entries()) {
            await rejected(`hostile path ${index}`, 404, { method: 'GET', ip: `2001:db8:8::${index + 1}` }, path);
        }
    });

    await t.test('a sixth same-IP POST is denied before an outbound validation call', async () => {
        const callsBefore = verificationCalls.length;
        const rowsBefore = await rowCount();
        for (let index = 0; index < 6; index++) {
            const response = await mf.dispatchFetch('https://trydigishot.com/api/waitlist', options({ ip: '2001:db8:9::1' }));
            assert.equal(response.status, index < 5 ? 200 : 429);
            if (index === 5) assert.equal(response.headers.get('Retry-After'), '60');
            await response.arrayBuffer();
        }
        assert.equal(verificationCalls.length - callsBefore, 5);
        assert.equal(await rowCount() - rowsBefore, 5);
    });

    await t.test('twelve concurrent same-IP POSTs permit at most five validations and writes', async () => {
        const callsBefore = verificationCalls.length;
        const rowsBefore = await rowCount();
        const statuses = await Promise.all(Array.from({ length: 12 }, async () => {
            const response = await mf.dispatchFetch('https://trydigishot.com/api/waitlist', options({ ip: '2001:db8:a::1' }));
            await response.arrayBuffer();
            return response.status;
        }));
        assert.equal(statuses.filter(status => status === 200).length, 5);
        assert.equal(statuses.filter(status => status === 429).length, 7);
        assert.equal(verificationCalls.length - callsBefore, 5);
        assert.equal(await rowCount() - rowsBefore, 5);
        assert.equal((await db.prepare('SELECT COUNT(*) AS total FROM waitlist_confirmation_outbox').first()).total, 10);
        assert.equal((await db.prepare('SELECT COUNT(*) AS total FROM waitlist_signups WHERE confirm_sent != 0').first()).total, 0);
    });

    t.diagnostic('64 bounded adversarial HTTP cases; 10 successful fixture validations/inserts; no real provider or email traffic.');
});
