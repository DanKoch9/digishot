import { PASSWORD_HASH, seedAdminSession, SESSION_TOKEN, DEV_SESSION_TOKEN } from './helpers/admin-session.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { handleRequest } from '../src/server/request-handler.ts';
import { processDueCampaigns } from '../src/server/lib/campaign-delivery.ts';
import { buildConfirmationMime } from '../src/server/lib/confirmation-mime.ts';
import { createDatabase } from './helpers/sqlite-d1.mjs';

const draft = { subject: 'Next drop 📸', html: '<html><body><h1>Coming soon</h1></body></html>', text: 'Coming soon' };
const origin = 'https://admin.trydigishot.com';
const devOrigin = 'https://dev.admin.trydigishot.com';

function setup(t) {
    const db = createDatabase();
    db.sqlite.exec(readFileSync(new URL('../migrations/0003_email_campaigns.sql', import.meta.url), 'utf8'));
    t.after(db.close);
    const env = { DB: db.DB, ENVIRONMENT: 'production', EMAIL_ADMIN_TOKEN: PASSWORD_HASH, EMAIL_ADMIN_TOKEN_DEV: PASSWORD_HASH, EMAIL: { send: async () => ({ messageId: 'cloudflare-accepted' }) } };
    const cookie = seedAdminSession(db, env, origin);
    const request = (path = '', body, headers = {}) => handleRequest(new Request(`${origin}/api/admin/emails${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', ...headers },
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
    assert.equal((await db.request('', undefined, { Cookie: '' })).status, 401);
    assert.equal((await db.request('', draft, { Origin: 'https://attacker.example' })).status, 403);
    assert.equal((await db.request('', draft, { Origin: '' })).status, 403);
    db.env.EMAIL_ADMIN_TOKEN = '';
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
            headers: { Cookie: `__Host-digishot-admin=${SESSION_TOKEN}` },
        }), db.env);
        assert.equal(response.status, 403, host);
    }
    for (const method of ['GET', 'POST']) {
        const response = await handleRequest(new Request(`${origin}/api/admin/emails`, {
            method, headers: { Cookie: `__Host-digishot-admin=${SESSION_TOKEN}`, Origin: 'https://trydigishot.com' },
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

test('development admin uses only its preview binding and rejects cross-environment hosts', async t => {
    const db = setup(t);
    db.signup('dev-only@example.com');
    const env = { ...db.env, ENVIRONMENT: 'preview', EMAIL: undefined };
    seedAdminSession(db, env, devOrigin, DEV_SESSION_TOKEN);
    const request = (host, path = '', body) => handleRequest(new Request(`${host}/api/admin/emails${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: `__Host-digishot-admin=${DEV_SESSION_TOKEN}`, Origin: host, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env);
    const result = await (await request(devOrigin)).json();
    assert.equal(result.audience.total, 1);
    assert.equal(result.environment, 'preview');
    assert.equal(result.sendingAvailable, false);
    assert.equal(result.testAvailable, false);
    for (const host of [origin, 'https://dev.trydigishot.com', 'https://dev-digishot.example.workers.dev', 'http://dev.admin.trydigishot.com', `${devOrigin}:8443`, `${devOrigin}.attacker.example`]) {
        assert.equal((await request(host)).status, 403, host);
    }
    assert.equal((await handleRequest(new Request(`${devOrigin}/api/admin/emails`, {
        headers: { Cookie: `__Host-digishot-admin=${DEV_SESSION_TOKEN}` },
    }), db.env)).status, 403, 'production cannot expose its DB on the dev admin host');
    const id = crypto.randomUUID();
    assert.equal((await request(devOrigin, '', { ...draft, id })).status, 201);
    assert.equal((await request(devOrigin, `/${id}/prepare`, {})).status, 200);
    assert.equal((await request(devOrigin, `/${id}/send`, { confirm: 'SEND' })).status, 403);
});

test('campaign listing reports terminal skips separately from failures and unknown outcomes', async t => {
    const db = setup(t);
    const id = await queued(db, ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'e@example.com']);
    const rows = deliveries(db, id);
    for (const [index, state] of ['sent', 'failed', 'uncertain', 'skipped'].entries()) {
        db.sqlite.prepare('UPDATE email_campaign_deliveries SET status = ? WHERE id = ?').run(state, rows[index].id);
    }
    const result = await (await db.request()).json();
    const campaign = result.campaigns[0];
    assert.equal(campaign.total, 5);
    assert.equal(campaign.sent, 1);
    assert.equal(campaign.failed, 1);
    assert.equal(campaign.uncertain, 1);
    assert.equal(campaign.deliverySkipped, 1);
    assert.equal(result.sendingAvailable, true);
    assert.equal(result.environment, 'production');
});

test('draft creation freezes the audience once and never sends during preparation', async t => {
    const db = setup(t);
    db.signup('one@example.com');
    db.signup('two@example.com');
    const id = crypto.randomUUID();
    let calls = 0;
    db.env.EMAIL.send = async () => { calls++; return { messageId: 'accepted' }; };
    assert.equal((await db.request('', { ...draft, id })).status, 201);
    db.signup('later@example.com');
    await db.request('', { ...draft, id, subject: 'Changed' });
    assert.equal(db.campaign(id).subject, draft.subject);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM email_campaign_recipients').get().n, 2);
    assert.match(db.campaign(id).html, /UNSUBSCRIBE_URL/);
    assert.match(db.campaign(id).html, /Unsubscribe.*<\/body>/);
    assert.equal((await db.request(`/${id}/prepare`, {})).status, 200);
    assert.equal(db.campaign(id).eligible, 2);
    assert.equal(db.campaign(id).status, 'ready');
    assert.equal(calls, 0);
    const listing = await (await db.request()).json();
    assert.equal(listing.provider, 'cloudflare');
    assert.equal(listing.audience.total, 3);
    assert.equal(listing.campaigns[0].total, 2);
    assert.ok(!JSON.stringify(listing).includes('one@example.com'));
    assert.equal((await db.request('', { ...draft, id: crypto.randomUUID(), text: '' })).status, 400);
    assert.equal((await db.request('', { ...draft, id: crypto.randomUUID(), html: 'x'.repeat(230_000) })).status, 400);
});

async function queued(db, addresses = ['owned@example.com']) {
    for (const email of addresses) db.signup(email);
    const id = crypto.randomUUID();
    assert.equal((await db.request('', { ...draft, id })).status, 201);
    assert.equal((await db.request(`/${id}/prepare`, {})).status, 200);
    assert.equal((await db.request(`/${id}/send`, { confirm: 'SEND' })).status, 202);
    return id;
}

function deliveries(db, id) {
    return db.sqlite.prepare('SELECT * FROM email_campaign_deliveries WHERE campaign_id = ? ORDER BY id').all(id);
}

test('launch requires confirmation and queues once; overlapping processors call Cloudflare once per recipient', async t => {
    const db = setup(t);
    db.signup('new@example.com');
    db.signup('unsubscribed@example.com');
    const id = crypto.randomUUID();
    await db.request('', { ...draft, id });
    db.signup('later@example.com');
    db.sqlite.prepare('INSERT INTO email_campaign_unsubscribes (email) VALUES (?)').run('unsubscribed@example.com');
    await db.request(`/${id}/prepare`, {});
    assert.equal(db.campaign(id).eligible, 1);
    assert.equal(db.campaign(id).skipped, 1);
    assert.equal((await db.request(`/${id}/send`, {})).status, 400);
    db.env.ENVIRONMENT = 'preview';
    assert.equal((await db.request(`/${id}/send`, { confirm: 'SEND' })).status, 403);
    db.env.ENVIRONMENT = 'production';
    const responses = await Promise.all([db.request(`/${id}/send`, { confirm: 'SEND' }), db.request(`/${id}/send`, { confirm: 'SEND' })]);
    assert.deepEqual(responses.map(r => r.status).sort(), [202, 409]);
    const calls = [];
    db.env.EMAIL.send = async message => { calls.push(message); return { messageId: 'native-id' }; };
    await Promise.all([processDueCampaigns(db.env), processDueCampaigns(db.env)]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].to, 'new@example.com');
    assert.equal(calls[0].from.email, 'jan.michalek@trydigishot.com');
    assert.equal(calls[0].replyTo, 'jan.michalek@trydigishot.com');
    assert.ok(!calls[0].html.includes('UNSUBSCRIBE_URL'));
    assert.match(calls[0].unsubscribeUrl, /^https:\/\/trydigishot.com\/api\/email\/unsubscribe\?token=/);
    assert.match(buildConfirmationMime(calls[0]), /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
    assert.equal(db.campaign(id).status, 'submitted');
    assert.deepEqual(deliveries(db, id).map(d => d.status), ['sent', 'skipped']);
    assert.equal((await db.request(`/${id}/send`, { confirm: 'SEND' })).status, 409);
});

test('known quota rejections retry later, while unknown outcomes and stale claims never resend', async t => {
    const db = setup(t);
    const id = await queued(db);
    let calls = 0;
    db.env.EMAIL.send = async () => { calls++; throw Object.assign(new Error('quota'), { code: 'E_RATE_LIMIT_EXCEEDED' }); };
    await processDueCampaigns(db.env);
    let delivery = deliveries(db, id)[0];
    assert.equal(delivery.status, 'pending');
    assert.equal(delivery.attempts, 1);
    assert.ok(delivery.next_attempt_at > Date.now());
    await processDueCampaigns(db.env);
    assert.equal(calls, 1);
    db.sqlite.prepare('UPDATE email_campaign_deliveries SET next_attempt_at = 0').run();
    db.env.EMAIL.send = async () => { calls++; throw new Error('response lost'); };
    await processDueCampaigns(db.env);
    assert.equal(deliveries(db, id)[0].status, 'uncertain');
    assert.equal(db.campaign(id).status, 'uncertain');
    await processDueCampaigns(db.env);
    assert.equal(calls, 2);
    const stale = await queued(db, ['stale@example.com']);
    db.sqlite.prepare("UPDATE email_campaign_deliveries SET status = 'sending', claimed_at = 0 WHERE campaign_id = ?").run(stale);
    await processDueCampaigns(db.env);
    assert.equal(deliveries(db, stale)[0].status, 'uncertain');
    assert.equal(calls, 2);
});

test('permanent provider rejections fail; database failure after acceptance never retries delivery', async t => {
    const db = setup(t);
    const id = await queued(db);
    db.env.EMAIL.send = async () => { throw Object.assign(new Error('suppressed'), { code: 'E_RECIPIENT_SUPPRESSED' }); };
    await processDueCampaigns(db.env);
    assert.equal(deliveries(db, id)[0].status, 'failed');
    const second = await queued(db, ['second@example.com']);
    let calls = 0;
    db.env.EMAIL.send = async () => { calls++; return { messageId: 'accepted-but-write-lost' }; };
    db.DB.beforeExecute = query => { if (query.includes("SET status = 'sent'")) throw new Error('D1 write failed'); };
    await processDueCampaigns(db.env);
    assert.ok(deliveries(db, second).every(d => d.status === 'uncertain'));
    await processDueCampaigns(db.env);
    assert.equal(calls, 2);
});

test('only ten recipients per tick, no delivery in preview/local or without a binding', async t => {
    const db = setup(t);
    const id = await queued(db, Array.from({ length: 12 }, (_, i) => `owned${i}@example.com`));
    let calls = 0;
    db.env.EMAIL.send = async () => { calls++; return { messageId: `accepted-${calls}` }; };
    await processDueCampaigns({ ...db.env, ENVIRONMENT: 'preview' });
    await processDueCampaigns({ ...db.env, ENVIRONMENT: 'local' });
    await processDueCampaigns({ ...db.env, EMAIL: undefined });
    assert.equal(calls, 0);
    await processDueCampaigns(db.env);
    assert.equal(calls, 10);
    assert.equal(db.campaign(id).status, 'sending');
    await processDueCampaigns(db.env);
    assert.equal(calls, 12);
    assert.equal(db.campaign(id).status, 'submitted');
});

test('unsubscribe GET is read-only; POST opts out future deliveries and supports one-click', async t => {
    const db = setup(t);
    const id = await queued(db);
    let sent;
    db.env.EMAIL.send = async message => { sent = message; return { messageId: 'accepted' }; };
    await processDueCampaigns(db.env);
    const url = sent.unsubscribeUrl;
    assert.equal((await handleRequest(new Request(url), db.env)).status, 200);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM email_campaign_unsubscribes').get().n, 0);
    const response = await handleRequest(new Request(url, { method: 'POST', body: 'List-Unsubscribe=One-Click' }), db.env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM email_campaign_unsubscribes').get().n, 1);
    assert.equal((await handleRequest(new Request(url, { method: 'POST' }), db.env)).status, 200);
    const next = crypto.randomUUID();
    await db.request('', { ...draft, id: next });
    await db.request(`/${next}/prepare`, {});
    assert.equal(db.campaign(next).eligible, 0);
    assert.equal((await db.request(`/${next}/send`, { confirm: 'SEND' })).status, 409);
    assert.equal((await handleRequest(new Request('https://trydigishot.com/api/email/unsubscribe?token=bad'), db.env)).status, 400);
    assert.equal((await handleRequest(new Request(url.replace('trydigishot.com', 'admin.trydigishot.com')), db.env)).status, 404);
});

test('test email targets one address through the existing EMAIL binding; missing binding fails safely', async t => {
    const db = setup(t);
    const calls = [];
    db.env.EMAIL.send = async message => { calls.push(message); return { messageId: 'test-one' }; };
    assert.equal((await db.request('/test', { ...draft, to: 'owned@example.com,other@example.com' })).status, 400);
    assert.equal((await db.request('/test', { ...draft, to: 'owned@example.com' })).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].to, 'owned@example.com');
    assert.equal(calls[0].from.email, 'jan.michalek@trydigishot.com');
    assert.match(calls[0].subject, /^\[TEST\]/);
    assert.equal(calls[0].unsubscribeUrl, undefined);
    delete db.env.EMAIL;
    assert.equal((await db.request('/test', { ...draft, to: 'owned@example.com' })).status, 503);
});
