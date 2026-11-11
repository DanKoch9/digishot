import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { BOOTSTRAP_STATEMENTS } from '../src/server/lib/schema.ts';
import { workerModules } from './helpers/worker-modules.mjs';

// Wrap the real entrypoint to observe native email arguments and waitUntil.
// Routing, SQL, confirmation processing and Durable Objects are production code.
const fixture = `
    import worker from './worker.ts';
    export { WaitlistRateLimiter } from './worker.ts';

    export default { async fetch(request, bindings, runtimeCtx) {
        const url = new URL(request.url);
        const mode = url.searchParams.get('mode') || 'request';
        const recipient = mode + '@example.com';
        let calls = 0;
        const env = {
            ...bindings, ENVIRONMENT: mode === 'preview' ? 'preview' : 'production',
            CONFIRMATION_SENDING_ENABLED: mode === 'disabled' ? 'false' : 'true',
            ALLOWED_ORIGINS: 'https://trydigishot.com',
            TURNSTILE_HOSTNAMES: 'trydigishot.com', TURNSTILE_SECRET: 'fixture-secret',
            DEFAULT_DISCOUNT_CODE: 'DROP20',
            EMAIL_ADMIN_TOKEN: 'fixture-admin-token',
            WAITLIST_POST_LIMITER: { limit: async () => ({ success: true }) },
            EMAIL: { async send(message) {
                // EmailMessage's native constructor returns an envelope object.
                if (message.from !== 'jan.michalek@trydigishot.com' || message.to !== recipient) {
                    throw new Error('Wrong native envelope');
                }
                const raw = Object.values(message).find(value => typeof value === 'string' && value.startsWith('From:'));
                if (!raw?.includes('Reply-To: <jan.michalek@trydigishot.com>') ||
                    !raw.includes('charset=UTF-8') || !raw.includes('Content-Transfer-Encoding: base64')) {
                    throw new Error('Expected encoded MIME alternatives');
                }
                calls++;
                if (mode === 'campaign' && !raw.includes('List-Unsubscribe-Post: List-Unsubscribe=One-Click')) {
                    throw new Error('Expected campaign unsubscribe headers');
                }
                return { messageId: 'native-accepted-' + mode };
            } },
        };
        if (mode === 'no-email') delete env.EMAIL;
        const tasks = [];
        const ctx = { waitUntil(promise) {
            tasks.push(promise);
            runtimeCtx.waitUntil(promise);
        } };
        let response;
        if (mode === 'campaign') {
            const id = crypto.randomUUID();
            await env.DB.prepare("INSERT INTO email_campaigns(id, subject, html, text, status, eligible) VALUES (?, 'Test', '<p>Test</p>', 'Test', 'ready', 1)")
                .bind(id).run();
            await env.DB.prepare('INSERT INTO email_campaign_recipients(campaign_id, signup_id, email) VALUES (?, 999, ?)').bind(id, recipient).run();
            response = await worker.fetch(new Request('https://admin.trydigishot.com/api/admin/emails/' + id + '/send', {
                method: 'POST', headers: { Origin: 'https://admin.trydigishot.com', Authorization: 'Bearer fixture-admin-token', 'Content-Type': 'application/json' },
                body: JSON.stringify({ confirm: 'SEND' }),
            }), env, ctx);
            worker.scheduled({ cron: '* * * * *', scheduledTime: Date.now() }, env, ctx);
            await Promise.all(tasks);
            const delivery = await env.DB.prepare('SELECT status, provider_message_id FROM email_campaign_deliveries WHERE campaign_id = ?').bind(id).first();
            return Response.json({ calls, delivery, status: response.status });
        } else if (mode === 'scheduled') {
            await env.DB.prepare('INSERT INTO waitlist_signups (email, vip_number) VALUES (?1, (SELECT rows_added + 1 FROM waitlist_stats WHERE id = 1))')
                .bind(recipient).run();
            worker.scheduled({ cron: '* * * * *', scheduledTime: Date.now() }, env, ctx);
        } else {
            response = await worker.fetch(new Request('https://trydigishot.com/api/waitlist/', {
                method: 'POST', headers: {
                    Origin: 'https://trydigishot.com', 'Content-Type': 'application/json',
                    'cf-connecting-ip': mode,
                }, body: JSON.stringify({ email: recipient, 'cf-turnstile-response': 'valid' }),
            }), env, ctx);
        }
        await Promise.all(tasks);
        const saved = await env.DB.prepare('SELECT s.confirm_sent, o.status, o.attempts, o.provider_message_id FROM waitlist_signups s JOIN waitlist_confirmation_outbox o ON o.signup_id = s.id WHERE s.email = ?1')
            .bind(recipient).first();
        return Response.json({ calls, background: tasks.length, saved,
            response: response ? { status: response.status, body: await response.json() } : null });
    } };
`;

test('actual entrypoint exports its Durable Object and converts request/scheduled confirmations to native MIME', async t => {
    const mf = new Miniflare(convertV4MiniflareOptions({
        workers: [{
            modules: [
                { type: 'ESModule', path: fileURLToPath(new URL('../runtime-test-entry.js', import.meta.url)), contents: fixture },
                ...workerModules(),
            ],
            compatibilityDate: '2025-02-04', compatibilityFlags: ['nodejs_compat'],
            d1Databases: ['DB'],
            durableObjects: { WAITLIST_RATE_LIMITER: { className: 'WaitlistRateLimiter', useSQLite: true } },
            outboundService: async request => {
                assert.equal(request.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
                assert.equal(request.method, 'POST');
                return Response.json({ success: true, action: 'waitlist_signup', hostname: 'trydigishot.com' });
            },
        }],
    }));
    t.after(() => mf.dispose());
    const db = await mf.getD1Database('DB');
    await db.batch(BOOTSTRAP_STATEMENTS.map(sql => db.prepare(sql)));
    const result = async mode => {
        const response = await mf.dispatchFetch(`https://example.test/?mode=${mode}`);
        assert.equal(response.status, 200, await response.clone().text());
        return response.json();
    };

    const signup = await result('request');
    assert.equal(signup.response.status, 200);
    assert.deepEqual(signup.response.body, {
        success: true,
        message: 'If your email is registered, you will receive waitlist updates.',
    });
    assert.equal(signup.calls, 1);
    assert.ok(signup.background >= 1);
    assert.deepEqual(signup.saved, { confirm_sent: 1, status: 'sent', attempts: 1, provider_message_id: 'native-accepted-request' });

    const campaign = await result('campaign');
    assert.equal(campaign.status, 202);
    assert.equal(campaign.calls, 1);
    assert.deepEqual(campaign.delivery, { status: 'sent', provider_message_id: 'native-accepted-campaign' });

    const duplicate = await result('request');
    assert.equal(duplicate.response.status, 200);
    assert.deepEqual(duplicate.response, signup.response);
    assert.equal(duplicate.calls, 0);
    assert.equal(duplicate.saved.attempts, 1);

    const scheduled = await result('scheduled');
    assert.equal(scheduled.response, null);
    assert.equal(scheduled.calls, 1);
    assert.equal(scheduled.background, 2);
    assert.deepEqual(scheduled.saved, { confirm_sent: 1, status: 'sent', attempts: 1, provider_message_id: 'native-accepted-scheduled' });

    for (const mode of ['no-email', 'preview', 'disabled']) {
        const gated = await result(mode);
        assert.deepEqual(gated.response, signup.response);
        assert.equal(gated.calls, 0);
        assert.deepEqual(gated.saved, { confirm_sent: 0, status: 'pending', attempts: 0, provider_message_id: null });
    }
});
