import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { handleRequest } from '../src/server/request-handler.ts';
import { handleWaitlistRequest } from '../src/server/routes/waitlist.ts';
import { createDatabase } from './helpers/sqlite-d1.mjs';
import { getClientIp } from '../src/server/lib/security.ts';

let nextIp = 0;
function request(body = {}, options = {}) {
    const headers = new Headers({
        'Content-Type': 'application/json', Origin: 'https://trydigishot.com',
        'cf-connecting-ip': `192.0.2.${++nextIp}`,
        ...options.headers,
    });
    if (options.noOrigin) headers.delete('Origin');
    return new Request(options.url || 'https://trydigishot.com/api/waitlist', {
        method: options.method || 'POST', headers,
        ...((options.method || 'POST') === 'POST' ? { body: options.raw ?? JSON.stringify({
            email: 'owned@example.com', 'cf-turnstile-response': 'valid', ...body,
        }) } : {}),
    });
}

const limiter = { limit: async () => ({ success: true }) };
const sharedLimiter = { getByName: () => ({
    limit: async () => ({ success: true }),
    limitDaily: async () => ({ success: true, retryAfter: 3600 }),
}) };
const acknowledgement = {
    success: true,
    message: 'If your email is registered, you will receive waitlist updates.',
};
function environment(DB, overrides = {}) {
    return {
        DB, ENVIRONMENT: 'production', TURNSTILE_SECRET: 'test-fixture-production-secret',
        TURNSTILE_SITEKEY: 'test-fixture-public-sitekey', WAITLIST_POST_LIMITER: limiter,
        WAITLIST_GET_LIMITER: limiter, WAITLIST_RATE_LIMITER: sharedLimiter,
        CONFIRMATION_SENDING_ENABLED: 'false', ...overrides,
    };
}

function siteverify(t, responder = () => ({ success: true, action: 'waitlist_signup', hostname: 'trydigishot.com' })) {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
        assert.equal(init.method, 'POST');
        assert.ok(init.signal);
        calls++;
        return new Response(JSON.stringify(await responder(init.body.get('response'), init)), {
            headers: { 'Content-Type': 'application/json' },
        });
    });
    return () => calls;
}

function counts(sqlite) {
    return [
        sqlite.prepare('SELECT COUNT(*) AS total FROM waitlist_signups').get().total,
        sqlite.prepare('SELECT COUNT(*) AS total FROM waitlist_confirmation_outbox').get().total,
    ];
}

test('GET and config share an uncached budget; missing or broken remote counters fail closed before D1', async t => {
    const DB = { prepare: () => assert.fail('Rejected requests must not read D1'), batch: () => assert.fail('Rejected requests must not bootstrap D1') };
    const keys = [];
    const env = environment(DB, {
        WAITLIST_RATE_LIMITER: { getByName: key => { keys.push(key); return { limit: async max => { assert.equal(max, 30); return { success: false }; } }; } },
    });
    for (const path of ['/api/waitlist', '/api/waitlist/config']) {
        const response = await handleRequest(request({}, { method: 'GET', url: 'https://trydigishot.com' + path, headers: { 'cf-connecting-ip': '192.0.2.240' } }), env, {});
        assert.equal(response.status, 429);
        assert.equal(response.headers.get('Retry-After'), '60');
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
    assert.deepEqual(keys, ['get:192.0.2.240', 'get:192.0.2.240']);
    for (const ENVIRONMENT of ['production', 'preview', undefined]) {
        for (const WAITLIST_RATE_LIMITER of [undefined, { getByName: () => { throw new Error('offline'); } }, { getByName: () => ({ limit: async () => ({}) }) }]) {
            const response = await handleRequest(request({}, { method: 'GET' }), environment(DB, { ENVIRONMENT, WAITLIST_RATE_LIMITER }), {});
            assert.equal(response.status, 503);
            assert.equal(response.headers.get('Cache-Control'), 'no-store');
        }
    }
});

test('preview clients cannot rotate their budget with spoofed proxy headers', () => {
    const req = new Request('https://dev.trydigishot.com/api/waitlist', { headers: { 'x-real-ip': 'attacker-chosen', 'x-forwarded-for': 'another-key' } });
    assert.equal(getClientIp(req, { ENVIRONMENT: 'preview' }), 'unknown');
    assert.equal(getClientIp(req, { ENVIRONMENT: 'production' }), 'unknown');
});

test('alternate Worker hosts cannot bypass zone bot protection or consume daily budgets', async t => {
    const untouched = () => assert.fail('Unapproved API hosts must not call D1, rate limits or Siteverify');
    t.mock.method(globalThis, 'fetch', untouched);
    const env = environment({ prepare: untouched, batch: untouched }, {
        WAITLIST_RATE_LIMITER: { getByName: untouched },
        WAITLIST_GET_LIMITER: { limit: untouched }, WAITLIST_POST_LIMITER: { limit: untouched },
    });
    for (const host of ['digishot.example.workers.dev', 'trydigishot.com.evil.example', 'dev.trydigishot.com']) {
        for (const [method, path] of [['GET', '/api/waitlist'], ['POST', '/api/waitlist'], ['GET', '/api/waitlist/config']]) {
            const response = await handleRequest(request({}, { method, url: `https://${host}${path}` }), env);
            assert.equal(response.status, 403);
            assert.equal((await response.json()).error, 'Host is not allowed');
        }
    }
    const preview = { ...env, ENVIRONMENT: 'preview', ALLOWED_ORIGINS: 'https://dev.trydigishot.com' };
    assert.equal((await handleRequest(request({}, { method: 'GET', url: 'https://trydigishot.com/api/waitlist' }), preview)).status, 403);
    assert.equal((await handleRequest(request({}, { method: 'GET', url: 'https://digishot.example.workers.dev/health' }), env)).status, 200);
});

test('exhausted daily budgets return 503 with Retry-After before D1 or Siteverify', async t => {
    const DB = { prepare: () => assert.fail('Daily rejection must not read D1'), batch: () => assert.fail('Daily rejection must not bootstrap D1') };
    t.mock.method(globalThis, 'fetch', () => assert.fail('Daily rejection must not call Siteverify'));
    const calls = [];
    const env = environment(DB, { WAITLIST_RATE_LIMITER: { getByName: key => ({
        limit: async () => ({ success: true }),
        limitDaily: async method => { calls.push([key, method]); return { success: false, retryAfter: 1234 }; },
    }) } });
    for (const [method, path] of [['GET', '/api/waitlist'], ['GET', '/api/waitlist/config'], ['POST', '/api/waitlist']]) {
        const response = await handleRequest(request({}, { method, url: 'https://trydigishot.com' + path }), env);
        assert.equal(response.status, 503);
        assert.equal((await response.json()).code, 'DAILY_LIMIT_EXCEEDED');
        assert.equal(response.headers.get('Retry-After'), '1234');
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://trydigishot.com');
    }
    assert.deepEqual(calls, [['daily:v1:GET', 'GET'], ['daily:v1:GET', 'GET'], ['daily:v1:POST', 'POST']]);
    assert.equal((await handleRequest(request({}, { method: 'GET', url: 'https://trydigishot.com/health' }), env)).status, 200);
    assert.equal(calls.length, 3, 'health is independent of the waitlist budget');
});

test('GET config and stats share a daily counter across hosts/IPs while POST has its own budget', async () => {
    const DB = { prepare: () => assert.fail('Rejected requests must not query D1'), batch: () => assert.fail('Rejected requests must not bootstrap D1') };
    const counters = new Map();
    const env = environment(DB, { WAITLIST_RATE_LIMITER: { getByName: key => ({
        limit: async () => ({ success: true }),
        limitDaily: async () => {
            const count = counters.get(key) || 0;
            counters.set(key, count + 1);
            return { success: count < 2, retryAfter: 60 };
        },
    }) } });
    for (const host of ['trydigishot.com', 'www.trydigishot.com']) {
        const response = await handleRequest(request({}, { method: 'GET', url: `https://${host}/api/waitlist/config` }), env);
        assert.equal(response.status, 200);
    }
    const get = await handleRequest(request({}, { method: 'GET' }), env);
    assert.equal(get.status, 503);
    const post = await handleRequest(request({ 'cf-turnstile-response': '' }), env);
    assert.equal(post.status, 400, 'independent POST budget admits the request to token validation');
    assert.equal((await post.json()).code, 'TURNSTILE_REQUIRED');
    assert.deepEqual([...counters], [['daily:v1:GET', 3], ['daily:v1:POST', 1]]);
});

test('unavailable or malformed daily counters fail closed in production and preview', async () => {
    const DB = { prepare: () => assert.fail('Unavailable counter must not read D1'), batch: () => assert.fail('Unavailable counter must not bootstrap D1') };
    for (const ENVIRONMENT of ['production', 'preview']) {
        for (const limitDaily of [undefined, async () => { throw new Error('offline'); },
            ...[{}, { success: true }, { success: 'true', retryAfter: 1 },
                { success: true, retryAfter: 0 }, { success: false, retryAfter: 86401 },
                { success: false, retryAfter: 1.5 }].map(value => async () => value)]) {
            const env = environment(DB, { ENVIRONMENT, WAITLIST_RATE_LIMITER: {
                getByName: () => ({ limit: async () => ({ success: true }), limitDaily }),
            } });
            for (const [method, path] of [['GET', '/api/waitlist'], ['GET', '/api/waitlist/config'], ['POST', '/api/waitlist']]) {
                const response = await handleRequest(request({}, { method, url: 'https://trydigishot.com' + path }), env);
                assert.equal(response.status, 503);
                assert.equal(response.headers.get('Cache-Control'), 'no-store');
            }
        }
    }
});

test('simultaneous same-email signups insert one signup/job and return identical acknowledgements', async t => {
    const file = join(mkdtempSync(join(tmpdir(), 'digishot-signups-')), 'db.sqlite');
    const one = createDatabase({ path: file });
    const two = createDatabase({ path: file, bootstrap: false });
    t.after(() => { one.close(); two.close(); });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    siteverify(t);
    const responses = await Promise.all([
        handleWaitlistRequest(request({ email: ' SAME@Example.com ' }), environment(one.DB)),
        handleWaitlistRequest(request({ email: 'same@example.com', name: 'Honza', phone: '+420123456789' }), environment(two.DB)),
    ]);
    assert.deepEqual(responses.map(response => response.status), [200, 200]);
    const data = await Promise.all(responses.map(response => response.json()));
    assert.deepEqual(data, [acknowledgement, acknowledgement]);
    assert.deepEqual(counts(one.sqlite), [1, 1]);
    assert.equal(one.sqlite.prepare('SELECT rows_added FROM waitlist_stats').get().rows_added, 1);
    const signup = one.sqlite.prepare('SELECT email, name, phone, vip_number FROM waitlist_signups').get();
    assert.equal(signup.email, 'same@example.com');
    assert.equal(signup.name, 'Honza');
    assert.equal(signup.phone, '+420123456789');
    assert.equal(signup.vip_number, 1);
});

test('optional phones are bounded, stored and never overwrite an existing contact on duplicate signup', async t => {
    const db = createDatabase();
    t.after(() => db.close());
    siteverify(t);
    const env = environment(db.DB);
    await handleWaitlistRequest(request({ phone: '  +420 777 123 456  ' }), env);
    assert.equal(db.sqlite.prepare('SELECT phone FROM waitlist_signups').get().phone, '+420 777 123 456');
    await handleWaitlistRequest(request({ phone: '+420 111 222 333' }), env);
    assert.equal(db.sqlite.prepare('SELECT phone FROM waitlist_signups').get().phone, '+420 777 123 456');
    await handleWaitlistRequest(request({ email: 'empty@example.com', phone: ' ' }), env);
    assert.equal(db.sqlite.prepare('SELECT phone FROM waitlist_signups WHERE email = ?').get('empty@example.com').phone, null);
    await handleWaitlistRequest(request({ email: 'bounded@example.com', phone: '1'.repeat(100) }), env);
    assert.equal(db.sqlite.prepare('SELECT phone FROM waitlist_signups WHERE email = ?').get('bounded@example.com').phone.length, 40);
});

test('existing and new emails have identical POST responses without private details or membership totals', async t => {
    const db = createDatabase();
    t.after(db.close);
    siteverify(t);
    db.sqlite.prepare(`
        INSERT INTO waitlist_signups (email, vip_number, variant, discount_code, created_at)
        VALUES (?, ?, ?, ?, ?)
    `).run('existing@example.com', 812, 'sage', 'PRIVATE-CODE', '2025-01-02T03:04:05.000Z');
    const env = environment(db.DB);
    const existing = await handleWaitlistRequest(request({ email: 'existing@example.com' }), env);
    const fresh = await handleWaitlistRequest(request({ email: 'new@example.com' }), env);

    assert.equal(existing.status, 200);
    assert.equal(fresh.status, existing.status);
    assert.deepEqual([...fresh.headers], [...existing.headers]);
    assert.equal(existing.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await existing.json(), acknowledgement);
    assert.deepEqual(await fresh.json(), acknowledgement);
    assert.deepEqual(counts(db.sqlite), [2, 2]);
});

test('public stats reflect inserts, duplicates and deletions without returning record details', async t => {
    const db = createDatabase();
    t.after(db.close);
    siteverify(t);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
    const env = environment(db.DB);
    async function stats(total) {
        const response = await handleWaitlistRequest(request({}, { method: 'GET' }), env);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        assert.deepEqual(await response.json(), {
            success: true,
            stats: { totalSignups: total, remainingSignups: Math.max(0, 75 - total) },
        });
    }
    await stats(0);
    const first = await handleWaitlistRequest(request(), env);
    assert.deepEqual(await first.json(), acknowledgement);
    await stats(1);
    const duplicate = await handleWaitlistRequest(request(), env);
    assert.deepEqual(await duplicate.json(), acknowledgement);
    await stats(1);
    await handleWaitlistRequest(request({ email: 'second@example.com' }), env);
    await stats(2);
    db.sqlite.prepare('DELETE FROM waitlist_signups WHERE email = ?').run('owned@example.com');
    t.mock.timers.tick(6000);
    await stats(1);
});

test('public counts slow after 62 signups and reach the displayed goal only at 150', async t => {
    const db = createDatabase();
    t.after(db.close);
    // Start beyond the preceding test's isolate-cache expiry.
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120_000 });
    const env = environment(db.DB);
    const checkpoints = new Map([
        [0, 0], [61, 61], [62, 62], [63, 62], [68, 62], [69, 63],
        [75, 63], [100, 67], [125, 71], [149, 74], [150, 75], [160, 75],
    ]);
    let previous = 0;
    for (let actual = 0; actual <= 160; actual++) {
        if (actual > 0) {
            db.sqlite.prepare(`
                INSERT INTO waitlist_signups (email, vip_number, created_at)
                VALUES (?, ?, ?)
            `).run(`signup-${actual}@example.com`, actual, new Date().toISOString());
        }
        t.mock.timers.tick(6000);
        const response = await handleWaitlistRequest(request({}, { method: 'GET' }), env);
        assert.equal(response.status, 200);
        const body = await response.json();
        const { totalSignups, remainingSignups } = body.stats;
        assert.deepEqual(body, { success: true, stats: { totalSignups, remainingSignups } });
        assert.ok(Number.isSafeInteger(totalSignups));
        assert.ok(totalSignups >= previous && totalSignups <= previous + 1);
        assert.equal(totalSignups + remainingSignups, 75);
        assert.equal(remainingSignups === 0, actual >= 150);
        if (actual <= 62) assert.equal(totalSignups, actual);
        if (checkpoints.has(actual)) assert.equal(totalSignups, checkpoints.get(actual), `Actual signups: ${actual}`);
        previous = totalSignups;
    }
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS total FROM waitlist_signups').get().total, 160);
    assert.equal(db.sqlite.prepare('SELECT rows_added - rows_deleted AS total FROM waitlist_stats WHERE id = 1').get().total, 160);
});

test('new registration sends through waitUntil after commit; duplicate never starts another processor', async t => {
    const db = createDatabase();
    t.after(db.close);
    siteverify(t);
    const background = [];
    const ctx = { waitUntil: promise => background.push(promise) };
    let calls = 0;
    const env = environment(db.DB, {
        CONFIRMATION_SENDING_ENABLED: 'true',
        EMAIL: { send: async message => {
            assert.deepEqual(counts(db.sqlite), [1, 1]);
            assert.equal(message.to, 'owned@example.com');
            calls++;
            return { messageId: 'accepted-new-signup' };
        } },
    });
    assert.equal((await handleRequest(request(), env, ctx)).status, 200);
    await Promise.all(background);
    assert.equal(calls, 1);
    const totalBackground = background.length;
    const duplicate = await handleRequest(request(), env, ctx);
    assert.equal(duplicate.status, 200);
    assert.deepEqual(await duplicate.json(), acknowledgement);
    assert.equal(background.length, totalBackground);
    assert.equal(calls, 1);
    assert.equal(db.sqlite.prepare('SELECT confirm_sent FROM waitlist_signups').get().confirm_sent, 1);
});

test('duplicate cannot trigger a send of an existing pending job; VIP numbers survive deletion', async t => {
    const db = createDatabase();
    t.after(db.close);
    siteverify(t);
    const env = environment(db.DB);
    assert.equal((await handleWaitlistRequest(request(), env)).status, 200);
    let calls = 0;
    const enabled = { ...env, CONFIRMATION_SENDING_ENABLED: 'true', EMAIL: { send: async () => { calls++; return { messageId: 'unexpected' }; } } };
    const background = [];
    assert.equal((await handleWaitlistRequest(request(), enabled, { waitUntil: p => background.push(p) })).status, 200);
    await Promise.all(background);
    assert.equal(calls, 0);
    assert.equal(db.sqlite.prepare('SELECT status FROM waitlist_confirmation_outbox').get().status, 'pending');
    db.sqlite.prepare('DELETE FROM waitlist_signups').run();
    const response = await handleWaitlistRequest(request({ email: 'another@example.com' }), env);
    assert.deepEqual(await response.json(), acknowledgement);
    assert.equal(db.sqlite.prepare('SELECT vip_number FROM waitlist_signups').get().vip_number, 2);
    assert.equal(db.sqlite.prepare('SELECT rows_added - rows_deleted AS total FROM waitlist_stats').get().total, 1);
});

test('missing, expired, invalid, replayed, wrong-action and wrong-host tokens write no signup or job; fresh retry succeeds', async t => {
    const db = createDatabase();
    t.after(db.close);
    const seen = new Set();
    siteverify(t, token => {
        if (token === 'expired' || seen.has(token)) return { success: false, 'error-codes': ['timeout-or-duplicate'] };
        seen.add(token);
        if (token === 'invalid') return { success: false, 'error-codes': ['invalid-input-response'] };
        return { success: true, action: token === 'wrong-action' ? 'other_action' : 'waitlist_signup', hostname: token === 'wrong-host' ? 'evil.example' : 'trydigishot.com' };
    });
    const env = environment(db.DB);
    for (const token of ['', 'expired', 'invalid', 'wrong-action', 'wrong-host', 'wrong-host']) {
        const response = await handleWaitlistRequest(request({ 'cf-turnstile-response': token }), env);
        assert.equal(response.status, 400);
        assert.match((await response.json()).code, /^TURNSTILE_(REQUIRED|EXPIRED|INVALID)$/);
        assert.deepEqual(counts(db.sqlite), [0, 0]);
    }
    assert.equal((await handleWaitlistRequest(request({ 'cf-turnstile-response': 'fresh' }), env)).status, 200);
    assert.deepEqual(counts(db.sqlite), [1, 1]);
});

test('missing/failing production security bindings and provider validation outages fail closed before D1', async t => {
    let executions = 0;
    const db = createDatabase({ beforeExecute: () => executions++ });
    t.after(db.close);
    siteverify(t, token => {
        if (token === 'outage') throw new Error('network offline');
        if (token === 'malformed') return { success: 'true' };
        if (token === 'server-error') return { success: false, 'error-codes': ['internal-error'] };
        return { success: true, action: 'waitlist_signup', hostname: 'trydigishot.com' };
    });
    const badEnvs = [
        { WAITLIST_POST_LIMITER: undefined },
        { WAITLIST_POST_LIMITER: { limit: async () => { throw new Error('limiter offline'); } } },
        { WAITLIST_POST_LIMITER: { limit: async () => ({}) } },
        { TURNSTILE_SECRET: undefined },
        { TURNSTILE_SECRET: '1x0000000000000000000000000000000AA' },
    ];
    for (const overrides of badEnvs) {
        assert.equal((await handleWaitlistRequest(request(), environment(db.DB, overrides))).status, 503);
    }
    for (const token of ['outage', 'malformed', 'server-error']) {
        assert.equal((await handleWaitlistRequest(request({ 'cf-turnstile-response': token }), environment(db.DB))).status, 503);
    }
    assert.equal(executions, 0);
    assert.deepEqual(counts(db.sqlite), [0, 0]);
});

test('verification outages log the precise safe cause without secrets, tokens or provider text', async t => {
    const logs = [];
    t.mock.method(console, 'warn', message => logs.push(JSON.parse(message)));
    const DB = { prepare: () => assert.fail('Verification failures must not read D1'), batch: () => assert.fail('Verification failures must not bootstrap D1') };
    let respond;
    t.mock.method(globalThis, 'fetch', async () => respond());
    const cases = [
        ...['invalid-input-secret', 'missing-input-secret', 'internal-error'].map(code => ({
            code, response: () => Response.json({ success: false, 'error-codes': [code, 'sensitive-provider-text'] }),
        })),
        { code: 'SITEVERIFY_HTTP_ERROR', response: () => new Response('sensitive-provider-text', { status: 502 }), http_status: 502 },
        { code: 'SITEVERIFY_MALFORMED', response: () => Response.json({ success: 'sensitive-provider-text' }) },
        { code: 'SITEVERIFY_REQUEST_FAILED', response: () => { throw new Error('sensitive-provider-text'); } },
        { code: 'SECRET_MISSING', overrides: { TURNSTILE_SECRET: undefined } },
        { code: 'TEST_SECRET_FORBIDDEN', overrides: { TURNSTILE_SECRET: '1x0000000000000000000000000000000AA' } },
    ];
    for (const scenario of cases) {
        respond = scenario.response || (() => assert.fail('Invalid configuration must not call Siteverify'));
        const response = await handleWaitlistRequest(request(), environment(DB, scenario.overrides));
        assert.equal(response.status, 503);
        const body = await response.json();
        assert.equal(body.code, 'TURNSTILE_UNAVAILABLE');
        assert.doesNotMatch(JSON.stringify(body), /sensitive-provider-text|invalid-input-secret|test-fixture-production-secret/);
        assert.deepEqual(logs.at(-1), {
            event: 'turnstile_verification_unavailable', code: scenario.code,
            ...(scenario.http_status ? { http_status: scenario.http_status } : {}),
        });
    }
    assert.equal(logs.length, cases.length);
});

test('disallowed or absent origins and rate-limit rejection do not verify tokens or touch D1', async t => {
    const db = createDatabase();
    t.after(db.close);
    const verifyCalls = siteverify(t);
    const env = environment(db.DB);
    for (const options of [{ noOrigin: true }, { headers: { Origin: 'https://evil.example' } }, { headers: { Origin: 'null' } }]) {
        const response = await handleWaitlistRequest(request({}, options), env);
        assert.equal(response.status, 403);
        assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
    }
    const rateLimited = await handleWaitlistRequest(request(), { ...env, WAITLIST_POST_LIMITER: { limit: async () => ({ success: false }) } });
    assert.equal(rateLimited.status, 429);
    assert.equal(rateLimited.headers.get('Retry-After'), '60');
    assert.equal(verifyCalls(), 0);
    assert.deepEqual(counts(db.sqlite), [0, 0]);
});

test('bounded parser and input validation reject bad payloads before token validation', async t => {
    const db = createDatabase();
    t.after(db.close);
    const verifyCalls = siteverify(t);
    const cases = [
        [request({}, { raw: 'x'.repeat(4097) }), 413],
        [request({}, { raw: '{' }), 400],
        [request({}, { raw: 'null' }), 400],
        [request({}, { raw: '[]' }), 400],
        [request({ email: 'bad\r\n@example.com' }), 400],
        [request({}, { headers: { 'Content-Type': 'text/plain' } }), 415],
    ];
    for (const [req, status] of cases) assert.equal((await handleWaitlistRequest(req, environment(db.DB))).status, status);
    assert.equal(verifyCalls(), 0);
    assert.deepEqual(counts(db.sqlite), [0, 0]);
});

test('failed signup transaction rolls back signup, counters and outbox and does not send', async t => {
    const db = createDatabase({ beforeExecute: query => {
        if (query.includes('SELECT signups.id')) throw new Error('lookup failed');
    } });
    t.after(db.close);
    siteverify(t);
    let calls = 0;
    const background = [];
    const env = environment(db.DB, { CONFIRMATION_SENDING_ENABLED: 'true', EMAIL: { send: async () => { calls++; return { messageId: 'unexpected' }; } } });
    const response = await handleWaitlistRequest(request(), env, { waitUntil: p => background.push(p) });
    assert.equal(response.status, 500);
    await Promise.all(background);
    assert.equal(calls, 0);
    assert.deepEqual(counts(db.sqlite), [0, 0]);
    assert.equal(db.sqlite.prepare('SELECT rows_added FROM waitlist_stats').get().rows_added, 0);
});

test('legacy rows stay false without jobs after migration and duplicate enrichment', async t => {
    const db = createDatabase({ bootstrap: false });
    t.after(db.close);
    db.sqlite.exec(readFileSync(new URL('../migrations/0001_waitlist.sql', import.meta.url), 'utf8'));
    db.sqlite.prepare('INSERT INTO waitlist_signups(email,vip_number) VALUES (?,?)').run('owned@example.com', 40);
    db.sqlite.exec(readFileSync(new URL('../migrations/0002_waitlist_confirmations.sql', import.meta.url), 'utf8'));
    siteverify(t);
    const response = await handleWaitlistRequest(request({ name: 'Legacy enrichment' }), environment(db.DB));
    assert.equal(response.status, 200);
    assert.deepEqual(counts(db.sqlite), [1, 0]);
    assert.equal(db.sqlite.prepare('SELECT confirm_sent FROM waitlist_signups').get().confirm_sent, 0);
    const fresh = await handleWaitlistRequest(request({ email: 'new@example.com' }), environment(db.DB));
    assert.deepEqual(await fresh.json(), acknowledgement);
    assert.equal(db.sqlite.prepare('SELECT vip_number FROM waitlist_signups WHERE email = ?').get('new@example.com').vip_number, 41);
});

test('fresh bootstrap creates the same atomic signup/outbox without request-time ALTER', async t => {
    const queries = [];
    const db = createDatabase({ bootstrap: false, beforeExecute: query => queries.push(query) });
    t.after(db.close);
    siteverify(t);
    assert.equal((await handleWaitlistRequest(request(), environment(db.DB))).status, 200);
    assert.deepEqual(counts(db.sqlite), [1, 1]);
    assert.ok(queries.every(query => !/\bALTER\b/i.test(query)));
});

test('configuration exposes only public key, CORS matches apex/www, and public resend endpoint is absent', async t => {
    const db = createDatabase();
    t.after(db.close);
    const env = environment(db.DB);
    const ctx = { waitUntil: () => {} };
    const config = await handleRequest(request({}, { method: 'GET', url: 'https://trydigishot.com/api/waitlist/config', headers: { Origin: 'https://www.trydigishot.com' } }), env, ctx);
    assert.deepEqual(await config.json(), { sitekey: 'test-fixture-public-sitekey' });
    assert.equal(config.headers.get('Access-Control-Allow-Origin'), 'https://www.trydigishot.com');
    const preflight = await handleRequest(request({}, { method: 'OPTIONS' }), env, ctx);
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://trydigishot.com');
    assert.equal((await handleRequest(request({}, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), env, ctx)).status, 403);
    assert.equal((await handleRequest(request({}, { url: 'https://trydigishot.com/api/waitlist/resend' }), env, ctx)).status, 404);
    assert.equal((await handleRequest(request({}, { method: 'GET', url: 'https://trydigishot.com/api/waitlist/config' }), { ...env, TURNSTILE_SITEKEY: '' }, ctx)).status, 503);
});

test('local dummy validation is scoped to loopback; production never accepts dummy keys', async t => {
    const db = createDatabase();
    t.after(db.close);
    siteverify(t, () => ({ success: true, action: 'test', hostname: 'localhost' }));
    const local = environment(db.DB, { ENVIRONMENT: 'local', TURNSTILE_SECRET: '1x0000000000000000000000000000000AA', WAITLIST_POST_LIMITER: undefined });
    const localRequest = request({ 'cf-turnstile-response': 'XXXX.DUMMY.TOKEN.XXXX' }, { url: 'http://localhost:8787/api/waitlist', headers: { Origin: 'http://localhost:8787' } });
    assert.equal((await handleWaitlistRequest(localRequest, local)).status, 200);
    assert.equal((await handleWaitlistRequest(request(), { ...local, ENVIRONMENT: 'production', WAITLIST_POST_LIMITER: limiter })).status, 503);
});

test('actual Cloudflare testing-key metadata works locally without relaxing real-token action/host checks', async t => {
    const db = createDatabase();
    t.after(db.close);
    let testingMetadata = true;
    siteverify(t, () => ({
        success: true, hostname: 'example.com',
        metadata: { result_with_testing_key: testingMetadata },
    }));
    const local = environment(db.DB, { ENVIRONMENT: 'local', TURNSTILE_SECRET: '1x0000000000000000000000000000000AA', WAITLIST_POST_LIMITER: undefined });
    const localOptions = { url: 'http://localhost:8787/api/waitlist', headers: { Origin: 'http://localhost:8787' } };
    assert.equal((await handleWaitlistRequest(request({ 'cf-turnstile-response': 'XXXX.DUMMY.TOKEN.XXXX' }, localOptions), local)).status, 200);
    assert.equal((await handleWaitlistRequest(request({ 'cf-turnstile-response': 'other-token' }, localOptions), local)).status, 400);
    testingMetadata = false;
    assert.equal((await handleWaitlistRequest(request({ 'cf-turnstile-response': 'XXXX.DUMMY.TOKEN.XXXX' }, localOptions), local)).status, 400);
    testingMetadata = true;
    assert.equal((await handleWaitlistRequest(request({ 'cf-turnstile-response': 'XXXX.DUMMY.TOKEN.XXXX' }, localOptions), { ...local, TURNSTILE_HOSTNAMES: '' })).status, 400);
    assert.equal((await handleWaitlistRequest(request(), environment(db.DB))).status, 400);
    assert.deepEqual(counts(db.sqlite), [1, 1]);
});
