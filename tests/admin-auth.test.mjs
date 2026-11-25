import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabase } from './helpers/sqlite-d1.mjs';
import { PASSWORD, PASSWORD_HASH, digest } from './helpers/admin-session.mjs';
import { handleRequest } from '../src/server/request-handler.ts';
import { parseAdminPasswordHash, verifyAdminPassword } from '../src/server/lib/admin-password.ts';

const prod = 'https://admin.trydigishot.com';
const dev = 'https://dev.admin.trydigishot.com';
const DEV_HASH = 'pbkdf2-sha256:600000:66656463626139383736353433323130:28def4f3b0fbad3bb6641d8ad3856c27e87b431a7d41218fa2d4cb3838d9ad81';

function fixture(t) {
    const db = createDatabase();
    t.after(db.close);
    const counters = new Map();
    const env = { DB: db.DB, ENVIRONMENT: 'production', EMAIL_ADMIN_TOKEN: PASSWORD_HASH,
        EMAIL_ADMIN_TOKEN_DEV: DEV_HASH, WAITLIST_RATE_LIMITER: { getByName(key) {
            return { limit: async () => {
                counters.set(key, (counters.get(key) || 0) + 1);
                return { success: counters.get(key) <= 5 };
            } };
        } } };
    env.ADMIN_AUTHENTICATOR = { getByName: () => ({ verify: async password => ({
        status: 'ok', verified: verifyAdminPassword(password, env.ENVIRONMENT === 'production' ? env.EMAIL_ADMIN_TOKEN : env.EMAIL_ADMIN_TOKEN_DEV),
        credentialHash: digest(env.ENVIRONMENT === 'production' ? env.EMAIL_ADMIN_TOKEN : env.EMAIL_ADMIN_TOKEN_DEV),
    }) }) };
    const request = (path, { method = 'GET', origin = prod, body, headers = {}, environment = env } = {}) => handleRequest(new Request(origin + path, {
        method, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), environment);
    const login = (password = PASSWORD, options = {}) => request('/api/admin/auth/login', { method: 'POST', body: { password }, ...options });
    return { ...db, env, counters, request, login };
}

test('PBKDF2-HMAC-SHA-256 verifies an independently generated native fixture and rejects unsafe settings', () => {
    assert.equal(verifyAdminPassword(PASSWORD, PASSWORD_HASH), true);
    assert.equal(verifyAdminPassword('wrong', PASSWORD_HASH), false);
    assert.equal(verifyAdminPassword(PASSWORD + ' ', PASSWORD_HASH), false);
    for (const hash of [undefined, 'old-plaintext-key', PASSWORD_HASH.replace('sha256', 'sha1'),
        PASSWORD_HASH.replace('600000', '100000'), PASSWORD_HASH.replace('600000', '1000001'),
        PASSWORD_HASH.replace('600000', '0600000'), PASSWORD_HASH + '0',
        PASSWORD_HASH.replace('30313233343536373839616263646566', 'abcd')]) {
        assert.equal(parseAdminPasswordHash(hash), null, hash);
    }
});

test('password login issues an HttpOnly host cookie; sessions authorize both APIs and logout revokes replays', async t => {
    const f = fixture(t);
    const response = await f.login();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), { authenticated: true });
    const cookie = response.headers.get('Set-Cookie');
    assert.match(cookie, /^__Host-digishot-admin=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure$/);
    assert.doesNotMatch(cookie, /Domain=/i);
    const headers = { Cookie: cookie.split(';')[0] };
    const raw = headers.Cookie.split('=')[1];
    const row = f.sqlite.prepare('SELECT * FROM admin_sessions').get();
    assert.equal(row.token_hash, digest(raw));
    assert.equal(row.credential_hash, digest(PASSWORD_HASH));
    assert.doesNotMatch(JSON.stringify(row), new RegExp(raw));
    for (const path of ['/api/admin/auth/session', '/api/admin/emails', '/api/admin/shop/orders']) {
        assert.equal((await f.request(path, { headers })).status, 200, path);
    }
    for (const token of [PASSWORD, PASSWORD_HASH, raw]) {
        assert.equal((await f.request('/api/admin/emails', { headers: { Authorization: 'Bearer ' + token } })).status, 401);
    }
    const logout = await f.request('/api/admin/auth/logout', { method: 'POST', headers });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get('Set-Cookie'), /Max-Age=0; Secure$/);
    assert.equal((await f.request('/api/admin/emails', { headers })).status, 401);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM admin_sessions').get().n, 0);
});

test('expiry, password rotation, tampering and duplicate cookies invalidate sessions', async t => {
    const f = fixture(t);
    const login = await f.login();
    const cookie = login.headers.get('Set-Cookie').split(';')[0];
    const check = value => f.request('/api/admin/auth/session', { headers: { Cookie: value } });
    assert.equal((await check(cookie + '; ' + cookie)).status, 401);
    assert.equal((await check(cookie.slice(0, -1) + (cookie.endsWith('a') ? 'b' : 'a'))).status, 401);
    f.env.EMAIL_ADMIN_TOKEN = DEV_HASH;
    assert.equal((await check(cookie)).status, 401);
    f.env.EMAIL_ADMIN_TOKEN = PASSWORD_HASH;
    f.sqlite.prepare('UPDATE admin_sessions SET expires_at = ?').run(Date.now());
    assert.equal((await check(cookie)).status, 401);
});

test('production and development use different passwords and reject cross-environment sessions even on a shared database', async t => {
    const f = fixture(t);
    const preview = { ...f.env, ENVIRONMENT: 'preview',
        ADMIN_AUTHENTICATOR: { getByName: () => ({ verify: async password => ({
            status: 'ok', verified: verifyAdminPassword(password, DEV_HASH), credentialHash: digest(DEV_HASH),
        }) }) },
    };
    assert.equal((await f.login('development password')).status, 401);
    assert.equal((await f.login(PASSWORD, { origin: dev, environment: preview })).status, 401);
    const production = await f.login();
    const development = await f.login('development password', { origin: dev, environment: preview });
    assert.equal(development.status, 200);
    const prodCookie = production.headers.get('Set-Cookie').split(';')[0];
    const devCookie = development.headers.get('Set-Cookie').split(';')[0];
    assert.notEqual(prodCookie, devCookie);
    assert.equal((await f.request('/api/admin/emails', { origin: dev, environment: preview, headers: { Cookie: prodCookie } })).status, 401);
    assert.equal((await f.request('/api/admin/shop/orders', { headers: { Cookie: devCookie } })).status, 401);
    assert.equal((await f.request('/api/admin/emails', { origin: dev, environment: preview, headers: { Cookie: devCookie } })).status, 200);
    delete preview.EMAIL_ADMIN_TOKEN_DEV;
    assert.equal((await f.login(PASSWORD, { origin: dev, environment: preview })).status, 503);
});

test('host, method and CSRF checks reject requests before password derivation or database access', async t => {
    const f = fixture(t);
    for (const options of [{ origin: 'https://trydigishot.com' }, { origin: dev },
        { headers: { Origin: 'https://evil.example' } }, { headers: { Origin: '' } },
        { headers: { 'Sec-Fetch-Site': 'cross-site' } }]) {
        assert.equal((await f.login(PASSWORD, options)).status, 403);
    }
    assert.equal((await f.request('/api/admin/auth/login')).status, 404);
    assert.equal((await f.request('/api/admin/auth/unknown', { method: 'POST' })).status, 404);
    assert.equal(f.counters.size, 0);
    const login = await f.login();
    const headers = { Cookie: login.headers.get('Set-Cookie').split(';')[0], Origin: 'https://evil.example' };
    for (const path of ['/api/admin/auth/logout', '/api/admin/shop/settings', '/api/admin/emails']) {
        assert.equal((await f.request(path, { method: 'POST', headers, body: {} })).status, 403);
    }
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM admin_sessions').get().n, 1);
});

test('persistent login budgets fail closed and bound attempts before reading passwords', async t => {
    const f = fixture(t);
    // Malformed bodies consume budget too, without invoking the password KDF.
    for (let i = 0; i < 5; i++) assert.equal((await f.login('')).status, 400);
    const blocked = await f.login();
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('Retry-After'), '60');
    for (const limiter of [undefined, { getByName() { throw new Error('offline'); } },
        { getByName: () => ({ limit: async () => ({}) }) }]) {
        assert.equal((await f.login(PASSWORD, { environment: { ...f.env, WAITLIST_RATE_LIMITER: limiter } })).status, 503);
    }
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM admin_sessions').get().n, 0);
});

test('login bounds request bodies and local cookies work only on local hosts', async t => {
    const f = fixture(t);
    for (const [password, headers] of [['a'.repeat(5000), {}], ['é'.repeat(513), {}], [PASSWORD, { 'Content-Type': 'text/plain' }]]) {
        assert.equal((await f.login(password, { headers })).status, 400);
    }
    const local = { ...f.env, ENVIRONMENT: 'local', EMAIL_ADMIN_TOKEN_DEV: PASSWORD_HASH };
    const result = await f.login(PASSWORD, { origin: 'http://localhost:8787', environment: local });
    assert.equal(result.status, 200);
    assert.match(result.headers.get('Set-Cookie'), /^digishot-admin-local=/);
    assert.doesNotMatch(result.headers.get('Set-Cookie'), /; Secure/);
    assert.equal((await f.login(PASSWORD, { origin: 'http://attacker.example', environment: local })).status, 403);
});
