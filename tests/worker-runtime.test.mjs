import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { BOOTSTRAP_STATEMENTS } from '../src/server/lib/schema.ts';
import { PASSWORD_HASH, SESSION_TOKEN, digest } from './helpers/admin-session.mjs';
import { workerModules } from './helpers/worker-modules.mjs';

// Wrap the real entrypoint to observe native email arguments and waitUntil.
// Routing, SQL, confirmation processing and Durable Objects are production code.
const fixture = `
    import worker from './worker.ts';
    export { WaitlistRateLimiter } from './worker.ts';

    export default { async fetch(request, bindings, runtimeCtx) {
        const url = new URL(request.url);
        const mode = url.searchParams.get('mode') || 'request';
        const recipient = mode === 'order' ? 'jan.michalek@trydigishot.com' : mode + '@example.com';
        let calls = 0;
        const env = {
            ...bindings, ENVIRONMENT: mode === 'preview' ? 'preview' : 'production',
            CONFIRMATION_SENDING_ENABLED: mode === 'disabled' ? 'false' : 'true',
            ORDER_SENDING_ENABLED: mode === 'order' ? 'true' : 'false',
            ALLOWED_ORIGINS: 'https://trydigishot.com',
            TURNSTILE_HOSTNAMES: 'trydigishot.com', TURNSTILE_SECRET: 'fixture-secret',
            DEFAULT_DISCOUNT_CODE: 'DROP20',
            EMAIL_ADMIN_TOKEN: '${PASSWORD_HASH}',
            WAITLIST_POST_LIMITER: { limit: async () => ({ success: true }) },
            EMAIL: { async send(message) {
                if (mode === 'order' && typeof message.from === 'object') {
                    if (message.from.email !== 'jan.michalek@trydigishot.com' || message.to !== recipient
                        || JSON.stringify(message.cc) !== JSON.stringify(['support@trydigishot.com'])
                        || message.replyTo !== 'jan.michalek@trydigishot.com'
                        || !message.text.includes('Dlouhá 12') || !message.html.includes('Dlouhá 12')) {
                        throw new Error('Expected structured order email to Jan with support CC and both bodies');
                    }
                    calls++;
                    return { messageId: 'native-accepted-order' };
                }
                // EmailMessage's native constructor returns an envelope object.
                if (message.from !== 'jan.michalek@trydigishot.com' || message.to !== (mode === 'order' ? 'buyer@example.com' : recipient)) {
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
        if (mode === 'order' || mode === 'campaign') {
            await env.DB.prepare('INSERT OR REPLACE INTO admin_sessions (token_hash, environment, origin, credential_hash, expires_at) VALUES (?, ?, ?, ?, ?)')
                .bind('${digest(SESSION_TOKEN)}', 'production', 'https://admin.trydigishot.com', '${digest(PASSWORD_HASH)}', Date.now() + 28800000).run();
        }
        let response;
        if (mode === 'order') {
            await env.DB.prepare("UPDATE shop_settings SET enabled = 1, iban = 'CZ5855000000001265098001', recipient = 'DigiShot' WHERE id = 1").run();
            const adminHeaders = { Origin: 'https://admin.trydigishot.com', Cookie: '__Host-digishot-admin=${SESSION_TOKEN}', 'Content-Type': 'application/json' };
            const restock = await worker.fetch(new Request('https://admin.trydigishot.com/api/admin/shop/stock/restock', {
                method: 'POST', headers: adminHeaders, body: JSON.stringify({ variant: 'black', quantity: 1, version: 0 }),
            }), env, ctx);
            const checkout = () => worker.fetch(new Request('https://trydigishot.com/api/orders', {
                method: 'POST', headers: { Origin: 'https://trydigishot.com', 'Content-Type': 'application/json', 'cf-connecting-ip': 'order' },
                body: JSON.stringify({ request_id: crypto.randomUUID(), receipt_token: 'a'.repeat(64),
                    name: 'Test Buyer', email: 'buyer@example.com', phone: '+420777123456', street: 'Dlouhá 12',
                    city: 'Praha', postal_code: '11000', country: 'CZ', variant: 'black', note: '',
                    version: 1, accept_terms: true, 'cf-turnstile-response': 'order-token' }),
            }), env, ctx);
            response = await checkout();
            const soldOut = await checkout();
            await Promise.all(tasks);
            const notification = await env.DB.prepare('SELECT status, provider_message_id FROM shop_order_notifications').first();
            const statusUpdates = [];
            for (const [previous, status] of [['awaiting_payment', 'paid'], ['paid', 'shipped']]) {
                const updated = await worker.fetch(new Request('https://admin.trydigishot.com/api/admin/shop/orders/1/status', {
                    method: 'POST', headers: adminHeaders,
                    body: JSON.stringify({ previous, status }),
                }), env, ctx);
                statusUpdates.push(updated.status);
                await Promise.all(tasks);
            }
            const customerEmails = (await env.DB.prepare('SELECT step, status FROM shop_customer_notifications ORDER BY id').all()).results;
            return Response.json({ calls, status: response.status, order: (await response.json()).order, notification, customerEmails, statusUpdates,
                restockStatus: restock.status, soldOutStatus: soldOut.status, soldOutCode: (await soldOut.json()).code });
        } else if (mode === 'campaign') {
            const id = crypto.randomUUID();
            await env.DB.prepare("INSERT INTO email_campaigns(id, subject, html, text, status, eligible) VALUES (?, 'Test', '<p>Test</p>', 'Test', 'ready', 1)")
                .bind(id).run();
            await env.DB.prepare('INSERT INTO email_campaign_recipients(campaign_id, signup_id, email) VALUES (?, 999, ?)').bind(id, recipient).run();
            response = await worker.fetch(new Request('https://admin.trydigishot.com/api/admin/emails/' + id + '/send', {
                method: 'POST', headers: { Origin: 'https://admin.trydigishot.com', Cookie: '__Host-digishot-admin=${SESSION_TOKEN}', 'Content-Type': 'application/json' },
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

test('actual entrypoint sends native MIME confirmations and order notifications to both recipients', async t => {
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
                const form = await request.formData();
                return Response.json({ success: true, action: form.get('response') === 'order-token' ? 'camera_order' : 'waitlist_signup', hostname: 'trydigishot.com' });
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

    const order = await result('order');
    assert.equal(order.restockStatus, 200);
    assert.equal(order.status, 201);
    assert.equal(order.soldOutStatus, 409);
    assert.equal(order.soldOutCode, 'OUT_OF_STOCK');
    assert.equal(order.calls, 4);
    assert.equal(order.order.total_cents, 149000);
    assert.equal(order.order.status, 'awaiting_payment');
    assert.deepEqual(order.notification, { status: 'sent', provider_message_id: 'native-accepted-order' });
    assert.deepEqual(order.statusUpdates, [200, 200]);
    assert.deepEqual(order.customerEmails, [
        { step: 'awaiting_payment', status: 'sent' }, { step: 'paid', status: 'sent' }, { step: 'shipped', status: 'sent' },
    ]);

    const duplicate = await result('request');
    assert.equal(duplicate.response.status, 200);
    assert.deepEqual(duplicate.response, signup.response);
    assert.equal(duplicate.calls, 0);
    assert.equal(duplicate.saved.attempts, 1);

    const scheduled = await result('scheduled');
    assert.equal(scheduled.response, null);
    assert.equal(scheduled.calls, 1);
    assert.equal(scheduled.background, 3);
    assert.deepEqual(scheduled.saved, { confirm_sent: 1, status: 'sent', attempts: 1, provider_message_id: 'native-accepted-scheduled' });

    for (const mode of ['no-email', 'preview', 'disabled']) {
        const gated = await result(mode);
        assert.deepEqual(gated.response, signup.response);
        assert.equal(gated.calls, 0);
        assert.deepEqual(gated.saved, { confirm_sent: 0, status: 'pending', attempts: 0, provider_message_id: null });
    }
});
