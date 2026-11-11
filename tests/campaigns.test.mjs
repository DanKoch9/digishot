import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { handleRequest } from '../src/server/request-handler.ts';
import { createDatabase } from './helpers/sqlite-d1.mjs';

const draft = { subject: 'Next drop 📸', html: '<html><body><h1>Coming soon</h1></body></html>', text: 'Coming soon' };
const origin = 'https://admin.trydigishot.com';

function setup(t) {
    const db = createDatabase();
    db.sqlite.exec(readFileSync(new URL('../migrations/0003_email_campaigns.sql', import.meta.url), 'utf8'));
    t.after(db.close);
    const env = { DB: db.DB, ENVIRONMENT: 'production', EMAIL_ADMIN_TOKEN: 'test-private-token', RESEND_API_KEY: 'test-provider-key' };
    const request = (path = '', body, headers = {}) => handleRequest(new Request(`${origin}/api/admin/emails${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${env.EMAIL_ADMIN_TOKEN}`, Origin: origin, 'Content-Type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env);
    const signup = email => db.sqlite.prepare('INSERT INTO waitlist_signups(email) VALUES (?)').run(email);
    const campaign = id => db.sqlite.prepare('SELECT * FROM email_campaigns WHERE id = ?').get(id);
    return { ...db, env, request, signup, campaign };
}

test('campaign endpoints fail closed before touching D1/provider', async t => {
    const db = setup(t);
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('Unexpected network'); });
    assert.equal((await db.request('', undefined, { Authorization: '' })).status, 401);
    assert.equal((await db.request('', draft, { Origin: 'https://attacker.example' })).status, 403);
    assert.equal((await db.request('', draft, { Origin: '' })).status, 403);
    db.env.RESEND_API_KEY = '';
    assert.equal((await db.request()).status, 503);
    assert.equal(calls, 0);
});

test('campaign API only accepts the HTTPS admin origin remotely, even with the correct token', async t => {
    const db = setup(t);
    for (const host of [
        'https://trydigishot.com', 'https://www.trydigishot.com', 'https://dev.trydigishot.com',
        'https://digishot.example.workers.dev', 'https://admin.trydigishot.com.attacker.example',
        'http://admin.trydigishot.com', 'https://admin.trydigishot.com:8443',
    ]) {
        const response = await handleRequest(new Request(`${host}/api/admin/emails`, {
            headers: { Authorization: `Bearer ${db.env.EMAIL_ADMIN_TOKEN}` },
        }), db.env);
        assert.equal(response.status, 403, host);
    }
    for (const method of ['GET', 'POST']) {
        const response = await handleRequest(new Request(`${origin}/api/admin/emails`, {
            method, headers: { Authorization: `Bearer ${db.env.EMAIL_ADMIN_TOKEN}`, Origin: 'https://trydigishot.com' },
            ...(method === 'POST' ? { body: '{}' } : {}),
        }), db.env);
        assert.equal(response.status, method === 'POST' ? 403 : 200);
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    }
    db.env.ENVIRONMENT = 'local';
    for (const host of ['http://localhost:8787', 'http://127.0.0.1:8787', 'http://[::1]:8787']) {
        assert.equal((await handleRequest(new Request(`${host}/api/admin/emails`), db.env)).status, 401);
    }
    assert.equal((await handleRequest(new Request('http://attacker.example/api/admin/emails'), db.env)).status, 403);
});

test('draft creation snapshots all addresses once and freezes its content on retry', async t => {
    const db = setup(t);
    db.signup('one@example.com');
    db.signup('two@example.com');
    const id = crypto.randomUUID();
    assert.equal((await db.request('', { ...draft, id })).status, 201);
    db.signup('later@example.com');
    assert.equal((await db.request('', { ...draft, id, subject: 'Changed' })).status, 201);
    assert.equal(db.campaign(id).subject, draft.subject);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM email_campaign_recipients').get().n, 2);
    assert.match(db.campaign(id).html, /RESEND_UNSUBSCRIBE_URL/);
    assert.match(db.campaign(id).html, /Unsubscribe.*<\/body>/);
    const listing = await (await db.request()).json();
    assert.equal(listing.audience.total, 3);
    assert.equal(listing.campaigns[0].total, 2);
    assert.ok(!JSON.stringify(listing).includes('one@example.com'));
    assert.equal((await db.request('', { ...draft, id: crypto.randomUUID(), text: '' })).status, 400);
    assert.equal((await db.request('', { ...draft, id: crypto.randomUUID(), html: 'x'.repeat(230_000) })).status, 400);
});

test('preparation syncs snapshot only, preserves opt-outs, creates an unsent broadcast and blocks duplicate submission', async t => {
    const db = setup(t);
    db.signup('new@example.com');
    db.signup('unsubscribed@example.com');
    const id = crypto.randomUUID();
    await db.request('', { ...draft, id });
    db.signup('later@example.com');
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        const path = new URL(url).pathname;
        const body = init.body && JSON.parse(init.body);
        calls.push({ path, body, method: init.method });
        if (path === '/segments') return Response.json({ id: 'segment-one' });
        if (path === '/contacts/new%40example.com') return Response.json({ message: 'not found' }, { status: 404 });
        if (path === '/contacts/unsubscribed%40example.com') return Response.json({ id: 'opted-out', unsubscribed: true });
        if (path === '/contacts') { assert.deepEqual(body, { email: 'new@example.com' }); return Response.json({ id: 'new-contact' }); }
        if (path === '/contacts/new-contact/segments/segment-one') return Response.json({ id: 'segment-one' });
        if (path === '/broadcasts') {
            assert.equal(body.from, 'DigiShot <jan.michalek@trydigishot.com>');
            assert.equal(body.segment_id, 'segment-one');
            assert.ok(!body.send);
            assert.match(body.html, /RESEND_UNSUBSCRIBE_URL/);
            return Response.json({ id: 'broadcast-one' });
        }
        if (path === '/broadcasts/broadcast-one/send') return Response.json({ id: 'broadcast-one' });
        assert.fail(`Unexpected provider request ${path}`);
    });
    assert.equal((await db.request(`/${id}/prepare`, {})).status, 200);
    assert.equal(db.campaign(id).eligible, 1);
    assert.equal(db.campaign(id).skipped, 1);
    assert.equal((await db.request(`/${id}/prepare`, {})).status, 200);
    assert.equal(db.campaign(id).status, 'ready');
    assert.equal((await db.request(`/${id}/send`, {})).status, 400);
    db.env.ENVIRONMENT = 'preview';
    assert.equal((await db.request(`/${id}/send`, { confirm: 'SEND' })).status, 403);
    db.env.ENVIRONMENT = 'production';
    const responses = await Promise.all([db.request(`/${id}/send`, { confirm: 'SEND' }), db.request(`/${id}/send`, { confirm: 'SEND' })]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
    assert.equal(db.campaign(id).status, 'submitted');
    assert.equal(calls.filter(c => c.path.endsWith('/send')).length, 1);
    assert.ok(!JSON.stringify(calls).includes('later@example.com'));
    assert.ok(!calls.some(c => c.method === 'PATCH'));
});

test('uncertain provider outcome is recorded and cannot be sent again', async t => {
    const db = setup(t);
    const id = crypto.randomUUID();
    await db.request('', { ...draft, id });
    db.sqlite.prepare("UPDATE email_campaigns SET status = 'ready', broadcast_id = 'broadcast-lost', eligible = 1 WHERE id = ?").run(id);
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('Response lost'); });
    assert.equal((await db.request(`/${id}/send`, { confirm: 'SEND' })).status, 502);
    assert.equal(db.campaign(id).status, 'uncertain');
    assert.equal((await db.request(`/${id}/send`, { confirm: 'SEND' })).status, 409);
    assert.equal(calls, 1);
});

test('failed preparation releases its lock and can resume; live leases block other processors', async t => {
    const db = setup(t);
    const id = crypto.randomUUID();
    await db.request('', { ...draft, id });
    db.sqlite.prepare('UPDATE email_campaigns SET locked_until = ? WHERE id = ?').run(Date.now() + 60_000, id);
    assert.equal((await db.request(`/${id}/prepare`, {})).status, 409);
    db.sqlite.prepare('UPDATE email_campaigns SET locked_until = 0 WHERE id = ?').run(id);
    t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'limited' }, { status: 429 }));
    assert.equal((await db.request(`/${id}/prepare`, {})).status, 502);
    assert.equal(db.campaign(id).locked_until, 0);
    assert.equal(db.campaign(id).status, 'preparing');
});

test('test send targets exactly one address without creating or sending a broadcast', async t => {
    const db = setup(t);
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        assert.equal(new URL(url).pathname, '/emails');
        const body = JSON.parse(init.body);
        assert.equal(body.from, 'DigiShot <jan.michalek@trydigishot.com>');
        assert.deepEqual(body.to, ['owned@example.com']);
        assert.match(body.subject, /^\[TEST\]/);
        assert.ok(!body.html.includes('RESEND_UNSUBSCRIBE_URL'));
        return Response.json({ id: 'test-one' });
    });
    assert.equal((await db.request('/test', { ...draft, to: 'owned@example.com,other@example.com' })).status, 400);
    assert.equal((await db.request('/test', { ...draft, to: 'owned@example.com' })).status, 200);
});
