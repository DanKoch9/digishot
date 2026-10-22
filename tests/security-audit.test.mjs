/**
 * Security audit evidence, 2026-10-19.
 * Run explicitly: node --test tests/security-audit.test.mjs
 *
 * These assertions reproduce the behavior observed during the audit. Passing
 * means the evidence is reproducible; it does NOT mean these behaviors should
 * be accepted as security requirements. Replace/invert affected assertions when
 * fixing the findings. This file is intentionally outside npm's unit-test list.
 *
 * Requests run through the real waitlist handler and production SQL on SQLite.
 * Successful, single-use Siteverify responses and delivery are fixture stubs;
 * this does not demonstrate defeating Turnstile or delivering real email.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { handleWaitlistRequest } from '../src/server/routes/waitlist.ts';
import { createDatabase } from './helpers/sqlite-d1.mjs';

let requestNumber = 0;

function request(method, body = {}, ip = '192.0.2.10') {
    const number = ++requestNumber;
    return new Request('https://trydigishot.com/api/waitlist', {
        method,
        headers: {
            Origin: 'https://trydigishot.com',
            'Content-Type': 'application/json',
            // Fixture models the trusted value supplied by Cloudflare. Clients
            // cannot establish an internet-facing bypass by spoofing this header.
            'CF-Connecting-IP': ip,
        },
        ...(method === 'POST' ? {
            body: JSON.stringify({ ...body, 'cf-turnstile-response': `solved-fixture-${number}` }),
        } : {}),
    });
}

function fixture(t, { sendingEnabled = false } = {}) {
    const db = createDatabase();
    const usedTokens = new Set();
    const sharedCounts = new Map();
    const nativeCounts = new Map();
    const deliveries = [];
    const background = [];
    const secret = 'security-audit-fixture-secret';

    t.after(db.close);
    // Test-context mocks are automatically restored when each test finishes.
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
        assert.equal(init.method, 'POST');
        assert.equal(init.body.get('secret'), secret);
        assert.ok(init.signal);
        const token = init.body.get('response');
        assert.match(token, /^solved-fixture-\d+$/);
        if (usedTokens.has(token)) {
            return Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'] });
        }
        usedTokens.add(token);
        return Response.json({ success: true, hostname: 'trydigishot.com', action: 'waitlist_signup' });
    });

    function limit(counts, key, maximum) {
        const count = counts.get(key) || 0;
        if (count >= maximum) return { success: false };
        counts.set(key, count + 1);
        return { success: true };
    }

    const env = {
        DB: db.DB,
        ENVIRONMENT: 'production',
        TURNSTILE_SECRET: secret,
        WAITLIST_RATE_LIMITER: {
            getByName: key => ({
                limit: async maximum => limit(sharedCounts, key, maximum),
                limitDaily: async method => ({ ...limit(sharedCounts, key, method === 'POST' ? 1000 : 10000), retryAfter: 3600 }),
            }),
        },
        WAITLIST_POST_LIMITER: { limit: async ({ key }) => limit(nativeCounts, key, 5) },
        WAITLIST_GET_LIMITER: { limit: async ({ key }) => limit(nativeCounts, key, 30) },
        CONFIRMATION_SENDING_ENABLED: sendingEnabled ? 'true' : 'false',
        EMAIL: {
            send: async message => {
                deliveries.push(message.to);
                return { messageId: `audit-accepted-${deliveries.length}` };
            },
        },
    };
    const ctx = { waitUntil: promise => background.push(promise) };
    const post = (body, ip) => handleWaitlistRequest(request('POST', body, ip), env, ctx);
    const count = async () => {
        const response = await handleWaitlistRequest(request('GET'), env, ctx);
        assert.equal(response.status, 200);
        return (await response.json()).stats.totalSignups;
    };
    const flush = () => Promise.all(background);
    return { ...db, post, count, flush, deliveries, usedTokens };
}

test('AUDIT EVIDENCE: an unowned existing email can acquire attacker contact details', async t => {
    const { sqlite, post, flush } = fixture(t);
    const email = 'victim@example.com';
    assert.equal((await post({ email })).status, 200);
    const contact = () => ({ ...sqlite.prepare('SELECT email, name, phone FROM waitlist_signups').get() });
    assert.deepEqual(contact(), { email, name: null, phone: null });

    assert.equal((await post({ email, name: 'Unrelated person', phone: '+420777000111' })).status, 200);
    const poisoned = { email, name: 'Unrelated person', phone: '+420777000111' };
    assert.deepEqual(contact(), poisoned);

    // Existing non-null contact details resist overwrite, including correction
    // by a later legitimate signup submitted with the rightful details.
    assert.equal((await post({ email, name: 'Actual owner', phone: '+420777999222' })).status, 200);
    assert.deepEqual(contact(), poisoned);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS total FROM waitlist_signups').get().total, 1);
    await flush();
});

test('AUDIT EVIDENCE: exact aggregate counts reveal duplicate membership during quiet traffic', async t => {
    const { post, count, flush } = fixture(t);
    assert.equal((await post({ email: 'known-member@example.com' })).status, 200);
    const before = await count();

    const existingResponse = await post({ email: 'known-member@example.com' });
    assert.equal(existingResponse.status, 200);
    const existingAcknowledgement = await existingResponse.json();
    const afterExisting = await count();

    const freshResponse = await post({ email: 'previously-absent@example.com' });
    assert.equal(freshResponse.status, 200);
    const freshAcknowledgement = await freshResponse.json();
    const afterFresh = await count();

    assert.deepEqual(existingAcknowledgement, freshAcknowledgement);
    assert.deepEqual([before, afterExisting, afterFresh], [1, 1, 2]);
    await flush();
});

test('AUDIT RESIDUAL ABUSE: distributed solved signups can send to distinct plus aliases', async t => {
    const { sqlite, post, flush, deliveries, usedTokens } = fixture(t, { sendingEnabled: true });
    const aliases = Array.from({ length: 6 }, (_, index) => `target+audit${index + 1}@example.com`);
    // For providers supporting plus addressing, these can route to one mailbox.
    // The fixture only proves distinct addresses are accepted and submitted to
    // the email binding. It does not assert how a real provider routes them.
    for (const email of aliases.slice(0, 5)) {
        assert.equal((await post({ email }, '192.0.2.20')).status, 200);
    }
    assert.equal((await post({ email: aliases[5] }, '192.0.2.20')).status, 429);
    assert.equal(usedTokens.size, 5, 'rate rejection must precede Siteverify');

    // A genuinely different source IP receives a separate budget. This is a
    // limitation of per-IP protection, not a header-spoofing/CAPTCHA bypass.
    assert.equal((await post({ email: aliases[5] }, '192.0.2.21')).status, 200);
    await flush();
    assert.deepEqual([...deliveries].sort(), [...aliases].sort());
    assert.equal(usedTokens.size, 6);
    assert.deepEqual({ ...sqlite.prepare(`
        SELECT COUNT(*) AS jobs, SUM(status = 'sent') AS sent, SUM(attempts) AS attempts
        FROM waitlist_confirmation_outbox
    `).get() }, { jobs: 6, sent: 6, attempts: 6 });
});
