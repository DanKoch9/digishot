import assert from 'node:assert/strict';
import test from 'node:test';
import { corsHeaders, hasApprovedOrigin, verifyTurnstile as verifyAction } from '../src/server/lib/security.ts';
import { handleOrderRequest } from '../src/server/routes/orders.ts';

// Standalone: node --test tests/security-turnstile-audit.test.mjs
// Every provider request is mocked. These tests check the application's trust
// boundary, not whether a live browser can solve Turnstile or whether Cloudflare
// itself rejects a genuine expired/replayed token.
const SECRET = 'audit-fixture-private-key';
const TOKEN = 'audit-fixture-token';
const DUMMY_SECRET = '1x0000000000000000000000000000000AA';
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
const ENV = {
    ENVIRONMENT: 'production',
    TURNSTILE_SECRET: SECRET,
    TURNSTILE_HOSTNAMES: 'trydigishot.com,www.trydigishot.com',
};
const verifyTurnstile = (token, request, env) => verifyAction(token, request, env, 'camera_order');
const VALID = { success: true, action: 'camera_order', hostname: 'trydigishot.com' };

function request({ url = 'https://trydigishot.com/api/orders', origin = 'https://trydigishot.com' } = {}) {
    const headers = new Headers({ 'Content-Type': 'application/json', 'cf-connecting-ip': '192.0.2.45' });
    if (origin !== undefined && origin !== null) headers.set('Origin', origin);
    return new Request(url, {
        method: 'POST', headers,
        body: JSON.stringify({ email: 'audit@example.com', 'cf-turnstile-response': TOKEN }),
    });
}

function mockSiteverify(t, respond = () => Response.json(VALID)) {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
        assert.equal(init.method, 'POST');
        assert.ok(init.signal instanceof AbortSignal);
        assert.ok(init.body instanceof URLSearchParams);
        calls.push({ url, init });
        return respond(init, calls.length);
    });
    return calls;
}

test('audit: 20 malformed token inputs are rejected before any provider request', async t => {
    const calls = mockSiteverify(t);
    const tokens = [
        undefined, null, false, true, 0, 1, NaN, Infinity, 1n, Symbol('token'),
        [], {}, [TOKEN], new String(TOKEN), () => TOKEN, '', ' ', '\n', '\t', 'x'.repeat(2049),
    ];
    for (const [index, token] of tokens.entries()) {
        const result = await verifyTurnstile(token, request(), ENV);
        assert.equal(result.success, false, `token case ${index}`);
        assert.equal(result.code, 'TURNSTILE_REQUIRED', `token case ${index}`);
        assert.equal(result.status, 400, `token case ${index}`);
    }
    assert.equal(calls.length, 0);
});

test('audit: 15 malformed provider responses cannot coerce success', async t => {
    t.mock.method(console, 'warn', () => {});
    let answer;
    mockSiteverify(t, () => Response.json(answer));
    const answers = [
        null, false, true, 0, 1, 'true', [], {},
        ...[null, 0, 1, 'true', 'false', {}, []].map(success => ({ ...VALID, success })),
    ];
    for (const [index, value] of answers.entries()) {
        answer = value;
        const result = await verifyTurnstile(TOKEN, request(), ENV);
        assert.equal(result.success, false, `provider shape ${index}`);
        assert.equal(result.code, 'TURNSTILE_UNAVAILABLE', `provider shape ${index}`);
        assert.equal(result.status, 503, `provider shape ${index}`);
    }
});

test('audit: 13 wrong or malformed actions are rejected', async t => {
    let action;
    mockSiteverify(t, () => Response.json({ ...VALID, action }));
    const actions = [
        undefined, null, 0, 1, true, {}, [], ['waitlist_signup'],
        'waitlist_signup\n', 'WAITLIST_SIGNUP', 'test', '', ' waitlist_signup',
    ];
    for (const [index, value] of actions.entries()) {
        action = value;
        const result = await verifyTurnstile(TOKEN, request(), ENV);
        assert.equal(result.success, false, `action case ${index}`);
        assert.equal(result.code, 'TURNSTILE_INVALID', `action case ${index}`);
    }
});

test('audit: 20 wrong or malformed hostnames are rejected', async t => {
    let hostname;
    mockSiteverify(t, () => Response.json({ ...VALID, hostname }));
    const hostnames = [
        undefined, null, 0, 1, true, {}, [], ['trydigishot.com'],
        'trydigishot.com.evil.example', 'evil.trydigishot.com', 'localhost', '127.0.0.1',
        'trydigishot.com.', 'TRYDIGISHOT.COM', 'trydigishot.com:443', 'https://trydigishot.com',
        '', 'trydigishot.com\n', 'trydigishot.com@evil.example', 'trydigishot.com/anything',
    ];
    for (const [index, value] of hostnames.entries()) {
        hostname = value;
        const result = await verifyTurnstile(TOKEN, request(), ENV);
        assert.equal(result.success, false, `hostname case ${index}`);
        assert.equal(result.code, 'TURNSTILE_INVALID', `hostname case ${index}`);
    }
});

test('audit: only successful mock responses with an exact allowed hostname and action pass', async t => {
    let hostname;
    const calls = mockSiteverify(t, () => Response.json({ ...VALID, hostname }));
    for (hostname of ['trydigishot.com', 'www.trydigishot.com']) {
        assert.deepEqual(await verifyTurnstile(TOKEN, request(), ENV), { success: true });
    }
    for (const { init } of calls) {
        assert.equal(init.body.get('secret'), SECRET);
        assert.equal(init.body.get('response'), TOKEN);
        assert.equal(init.body.get('remoteip'), '192.0.2.45');
    }
});

test('audit: all three published test secrets are forbidden in production and unknown environments', async t => {
    t.mock.method(console, 'warn', () => {});
    const calls = mockSiteverify(t);
    for (const ENVIRONMENT of ['production', undefined, 'typo', '', 'Production']) {
        for (const prefix of [1, 2, 3]) {
            const result = await verifyTurnstile(DUMMY_TOKEN, request(), {
                ...ENV, ENVIRONMENT,
                TURNSTILE_SECRET: `${prefix}x0000000000000000000000000000000AA`,
            });
            assert.equal(result.success, false);
            assert.equal(result.code, 'TURNSTILE_UNAVAILABLE');
        }
    }
    assert.equal(calls.length, 0);
});

test('audit: missing secrets reject before contacting the provider', async t => {
    t.mock.method(console, 'warn', () => {});
    const calls = mockSiteverify(t);
    for (const TURNSTILE_SECRET of [undefined, '']) {
        const result = await verifyTurnstile(TOKEN, request(), { ...ENV, TURNSTILE_SECRET });
        assert.equal(result.success, false);
        assert.equal(result.code, 'TURNSTILE_UNAVAILABLE');
    }
    assert.equal(calls.length, 0);
});

test('audit: provider rejection, simulated replay, and outages fail closed with safe diagnostics', async t => {
    const logs = [];
    t.mock.method(console, 'warn', value => logs.push(JSON.parse(value)));
    let respond;
    mockSiteverify(t, () => respond());
    const scenarios = [
        { response: () => Response.json({ success: false }), code: 'TURNSTILE_INVALID', status: 400 },
        { response: () => Response.json({ success: false, 'error-codes': ['invalid-input-response'] }), code: 'TURNSTILE_INVALID', status: 400 },
        { response: () => Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] }), code: 'TURNSTILE_EXPIRED', status: 400 },
        ...['invalid-input-secret', 'missing-input-secret', 'internal-error'].map(reason => ({
            response: () => Response.json({ success: false, 'error-codes': [reason] }),
            code: 'TURNSTILE_UNAVAILABLE', status: 503, diagnostic: reason,
        })),
        { response: () => new Response('audit-provider-private-body', { status: 502 }), code: 'TURNSTILE_UNAVAILABLE', status: 503, diagnostic: 'SITEVERIFY_HTTP_ERROR' },
        { response: () => new Response('{broken json'), code: 'TURNSTILE_UNAVAILABLE', status: 503, diagnostic: 'SITEVERIFY_REQUEST_FAILED' },
        { response: () => { throw new Error('audit-provider-private-body'); }, code: 'TURNSTILE_UNAVAILABLE', status: 503, diagnostic: 'SITEVERIFY_REQUEST_FAILED' },
        { response: () => { throw new DOMException('audit-provider-private-body', 'TimeoutError'); }, code: 'TURNSTILE_UNAVAILABLE', status: 503, diagnostic: 'SITEVERIFY_REQUEST_FAILED' },
    ];
    for (const scenario of scenarios) {
        respond = scenario.response;
        const result = await verifyTurnstile(TOKEN, request(), ENV);
        assert.equal(result.success, false);
        assert.equal(result.code, scenario.code);
        assert.equal(result.status, scenario.status);
        if (scenario.diagnostic) assert.equal(logs.at(-1).code, scenario.diagnostic);
        assert.doesNotMatch(JSON.stringify({ result, logs }), /audit-provider-private-body|audit-fixture-private-key|audit-fixture-token/);
    }
});

test('audit: both dummy provider formats require the exact local pair and loopback scope', async t => {
    t.mock.method(console, 'warn', () => {});
    let answer;
    mockSiteverify(t, () => Response.json(answer));
    const local = { ...ENV, ENVIRONMENT: 'local', TURNSTILE_SECRET: DUMMY_SECRET, TURNSTILE_HOSTNAMES: 'localhost,127.0.0.1' };
    for (answer of [
        { success: true, action: 'test', hostname: 'localhost' },
        { success: true, hostname: 'example.com', metadata: { result_with_testing_key: true } },
    ]) {
        for (const hostname of ['localhost', '127.0.0.1']) {
            const localRequest = request({ url: `http://${hostname}:8787/api/orders`, origin: `http://${hostname}:8787` });
            assert.deepEqual(await verifyTurnstile(DUMMY_TOKEN, localRequest, local), { success: true });
            for (const overrides of [
                { token: TOKEN },
                { env: { TURNSTILE_SECRET: SECRET } },
                { env: { TURNSTILE_HOSTNAMES: '' } },
                { env: { ENVIRONMENT: 'preview' } },
                { env: { ENVIRONMENT: 'production' } },
                { request: request() },
            ]) {
                const result = await verifyTurnstile(overrides.token ?? DUMMY_TOKEN, overrides.request ?? localRequest, { ...local, ...overrides.env });
                assert.equal(result.success, false);
            }
        }
    }
    for (const metadata of [undefined, null, {}, { result_with_testing_key: false }, { result_with_testing_key: 'true' }]) {
        answer = { success: true, hostname: 'example.com', metadata };
        assert.equal((await verifyTurnstile(DUMMY_TOKEN, request({ url: 'http://localhost:8787/api/orders' }), local)).success, false);
    }
});

test('audit: preview and production responses cannot cross hostname allowlists', async t => {
    let answer = VALID;
    mockSiteverify(t, () => Response.json(answer));
    const preview = { ...ENV, ENVIRONMENT: 'preview', TURNSTILE_HOSTNAMES: 'dev.trydigishot.com' };
    assert.equal((await verifyTurnstile(TOKEN, request(), preview)).success, false);
    answer = { ...VALID, hostname: 'dev.trydigishot.com' };
    assert.deepEqual(await verifyTurnstile(TOKEN, request(), preview), { success: true });
    assert.equal((await verifyTurnstile(TOKEN, request(), ENV)).success, false);
});

test('audit: denied origins cannot call verification, rate limits, or D1', async t => {
    const calls = mockSiteverify(t);
    const untouched = () => assert.fail('Denied origins must be rejected before using security or database bindings');
    const env = {
        ...ENV,
        DB: { prepare: untouched, batch: untouched },
        SHOP_RATE_LIMITER: { getByName: untouched },
        SHOP_POST_LIMITER: { limit: untouched },
    };
    const origins = [
        null, 'null', 'https://evil.example', 'https://trydigishot.com.evil.example',
        'http://trydigishot.com', 'https://trydigishot.com:444', 'https://trydigishot.com/',
        'https://trydigishot.com/path', 'https://dev.trydigishot.com', 'https://TRYDIGISHOT.COM',
    ];
    for (const origin of origins) {
        const req = request({ origin });
        assert.equal(hasApprovedOrigin(req, env), false);
        assert.equal(corsHeaders(req, env)['Access-Control-Allow-Origin'], undefined);
        const response = await handleOrderRequest(req, env);
        assert.equal(response.status, 403);
    }
    assert.equal(calls.length, 0);
    for (const origin of ['https://trydigishot.com', 'https://www.trydigishot.com']) {
        const req = request({ origin });
        assert.equal(hasApprovedOrigin(req, env), true);
        assert.equal(corsHeaders(req, env)['Access-Control-Allow-Origin'], origin);
    }
});
