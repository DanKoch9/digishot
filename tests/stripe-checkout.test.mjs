import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { handleRequest } from '../src/server/request-handler.ts';
import { reconcileStripeOrders } from '../src/server/routes/stripe.ts';
import { PASSWORD_HASH, seedAdminSession } from './helpers/admin-session.mjs';
import { createDatabase } from './helpers/sqlite-d1.mjs';

const local = 'http://localhost:8787';
const sessionPath = '/api/create-checkout-session';

function setup(t, origin = local) {
    const db = createDatabase();
    t.after(() => db.close());
    db.sqlite.exec("UPDATE shop_stock SET quantity = 2 WHERE variant = 'black'; UPDATE shop_settings SET enabled = 1, shipping_cents = 7900");
    const limiter = { limit: async () => ({ success: true }), limitDaily: async () => ({ success: true, retryAfter: 60 }) };
    const env = {
        DB: db.DB, ENVIRONMENT: origin === local ? 'local' : 'production', ALLOWED_ORIGINS: origin,
        TURNSTILE_SECRET: 'turnstile-fixture', TURNSTILE_HOSTNAMES: new URL(origin).hostname,
        SHOP_POST_LIMITER: limiter, SHOP_GET_LIMITER: limiter, SHOP_RATE_LIMITER: { getByName: () => limiter },
        STRIPE_SECRET_KEY: 'sk_test_fixture', VITE_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
        STRIPE_CHECKOUT_ENABLED: origin === local ? 'true' : 'false', EMAIL_ADMIN_TOKEN_DEV: PASSWORD_HASH, STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
    };
    const order = { request_id: crypto.randomUUID(), receipt_token: 'a'.repeat(64), name: 'Jan Novák',
        email: 'camera@example.test', phone: '+420777123456', street: 'Dlouhá 12', city: 'Praha', postal_code: '11000',
        country: 'CZ', variant: 'black', version: 1, accept_terms: true, 'cf-turnstile-response': 'fixture' };
    const cookie = origin === local ? seedAdminSession(db, env, local) : '';
    const sessions = new Map(), idempotency = new Map(), creates = [], refunds = new Map();
    const gateway = { amountOffset: 0, expireFailure: null };

    t.mock.method(globalThis, 'fetch', async (input, options) => {
        const url = new URL(input);
        if (url.hostname === 'challenges.cloudflare.com') {
            return Response.json({ success: true, hostname: new URL(origin).hostname, action: 'camera_order' });
        }
        if (url.hostname === 'api.stripe.com' && url.pathname === '/v1/checkout/sessions' && options.method === 'POST') {
            const fields = Object.fromEntries(new URLSearchParams(options.body));
            const key = new Headers(options.headers).get('idempotency-key');
            creates.push({ fields, key });
            let id = idempotency.get(key);
            if (!id) {
                id = `cs_test_${sessions.size + 1}`;
                idempotency.set(key, id);
                sessions.set(id, { id, client_secret: `${id}_secret`, livemode: env.ENVIRONMENT === 'production', mode: 'payment',
                    client_reference_id: fields.client_reference_id, currency: 'czk', payment_intent: 'pi_' + id,
                    amount_total: Number(fields['line_items[0][price_data][unit_amount]'])
                        + Number(fields['line_items[1][price_data][unit_amount]'] || 0) + gateway.amountOffset,
                    status: 'open', payment_status: 'unpaid' });
            }
            await new Promise(resolve => setImmediate(resolve));
            return Response.json(sessions.get(id));
        }
        if (url.pathname === '/v1/refunds') {
            if (options.method === 'GET') return Response.json({ data: [...refunds.values()], has_more: false });
            const fields = new URLSearchParams(options.body);
            const key = new Headers(options.headers).get('idempotency-key');
            if (!refunds.has(key)) refunds.set(key, { id: 're_test', status: 'succeeded', amount: 156900,
                metadata: { digishot_attempt: fields.get('metadata[digishot_attempt]') } });
            return Response.json(refunds.get(key));
        }
        if (url.pathname.endsWith('/expire') && options.method === 'POST') {
            const id = url.pathname.split('/').at(-2);
            const session = sessions.get(id);
            if (gateway.expireFailure === 'unavailable') {
                return Response.json({ error: { message: 'Stripe unavailable' } }, { status: 503 });
            }
            if (session?.status === 'open' && gateway.expireFailure === 'paid') {
                Object.assign(session, { status: 'complete', payment_status: 'paid' });
            }
            if (session?.status === 'open') return Response.json(Object.assign(session, { status: 'expired' }));
        }
        const id = url.pathname.split('/').pop();
        if (url.hostname === 'api.stripe.com' && options.method === 'GET' && sessions.has(id)) return Response.json(sessions.get(id));
        return Response.json({ error: { message: 'Unexpected test request' } }, { status: 400 });
    });
    function post(path, body, headers) {
        return handleRequest(new Request(origin + path, { method: 'POST', headers: {
            'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body) }), env);
    }
    function checkout(token = order.receipt_token, id = order.request_id) {
        return post(sessionPath, { order_id: id }, { Authorization: `Bearer ${token}` });
    }
    return { env, order, sessions, creates, gateway, refunds, cookie, sqlite: db.sqlite, post, checkout };
}

test('bank transfers are off by default even with a valid IBAN and Stripe credentials', async t => {
    const f = setup(t);
    f.sqlite.exec("UPDATE shop_settings SET iban = 'CZ5855000000001265098001'");
    const config = await (await handleRequest(new Request(local + '/api/shop/config'), f.env)).json();
    assert.equal(config.qr_enabled, undefined);
    assert.equal(config.stripe_checkout_enabled, true);
    assert.equal((await f.post('/api/orders', { ...f.order, payment_method: 'bank_transfer' })).status, 400);
    assert.equal((await f.post('/api/orders', { ...f.order, payment_draft: 'old', payment_confirmed: true })).status, 400);
    const card = await f.post('/api/orders', { ...f.order, payment_method: 'stripe' });
    assert.equal((await card.json()).order.payment_method, 'stripe');
});

test('opted-in dev checkout offers QR alongside Stripe without creating a Stripe hold for transfers', async t => {
    const f = setup(t);
    f.env.BANK_TRANSFER_ENABLED = 'true';
    f.sqlite.exec("UPDATE shop_settings SET iban = ''");
    const unavailable = await f.post('/api/orders', { ...f.order, payment_method: 'bank_transfer' });
    assert.equal(unavailable.status, 400);
    f.sqlite.exec("UPDATE shop_settings SET iban = 'CZ5855000000001265098001'");
    const config = await handleRequest(new Request(local + '/api/shop/config'), f.env);
    assert.equal((await config.json()).qr_enabled, true);
    const bank = await f.post('/api/orders', { ...f.order, payment_method: 'bank_transfer' });
    const { order } = await bank.json();
    assert.equal(order.payment_method, 'bank_transfer');
    assert.match(order.spayd, /\*ACC:CZ5855000000001265098001\*AM:1569\.00\*CC:CZK\*/);
    assert.equal(f.sqlite.prepare('SELECT stripe_expires_at FROM shop_orders').get().stripe_expires_at, null);
    const card = await f.post('/api/orders', { ...f.order, request_id: crypto.randomUUID(), payment_method: 'stripe' });
    assert.equal((await card.json()).order.payment_method, 'stripe');
});

test('duplicate submissions reserve one camera and concurrent checkout retries reuse its Session', async t => {
    const f = setup(t);
    const responses = await Promise.all([f.post('/api/orders', f.order), f.post('/api/orders', f.order)]);
    for (const response of responses) {
        assert.ok(response.ok);
        const { order } = await response.json();
        assert.equal(order.payment_method, 'stripe');
        assert.equal(order.test, true);
        assert.equal(order.total_cents, 156900);
        assert.equal(order.spayd, undefined);
    }
    assert.equal((await f.checkout('b'.repeat(64))).status, 404);
    assert.equal((await f.checkout(f.order.receipt_token, crypto.randomUUID())).status, 404);
    assert.equal((await f.post(sessionPath, { order_id: f.order.request_id })).status, 404);
    assert.equal((await f.post(`/api/orders/${f.order.request_id}/claim-payment`, {}, { Authorization: `Bearer ${f.order.receipt_token}` })).status, 409);
    assert.equal(f.creates.length, 0);
    f.sqlite.exec('UPDATE shop_settings SET shipping_cents = 0, version = version + 1');
    const attempts = await Promise.all([f.checkout(), f.checkout()]);
    for (const attempt of attempts) assert.deepEqual(await attempt.json(), { client_secret: 'cs_test_1_secret' });
    assert.ok(f.creates[0].key);
    assert.equal(new Set(f.creates.map(call => call.key)).size, 1);
    assert.equal(f.sessions.size, 1);
    const fields = f.creates[0].fields;
    assert.equal(fields['line_items[0][price_data][unit_amount]'], '149000');
    assert.equal(fields['line_items[1][price_data][unit_amount]'], '7900');
    assert.equal(fields['line_items[0][price_data][currency]'], 'czk');
    assert.equal(fields.return_url, local + '/return');
    const calls = f.creates.length;
    assert.deepEqual(await (await f.checkout()).json(), { client_secret: 'cs_test_1_secret' });
    assert.equal(f.creates.length, calls);
    f.sqlite.exec('UPDATE shop_orders SET stripe_expires_at = unixepoch() - 1');
    const expired = await f.checkout();
    assert.equal((await expired.json()).code, 'PAYMENT_EXPIRED');
    assert.equal(f.sessions.size, 1);
    assert.equal(f.sessions.get('cs_test_1').status, 'open');
    await Promise.all([reconcileStripeOrders(f.env), reconcileStripeOrders(f.env)]);
    assert.equal(f.sessions.get('cs_test_1').status, 'expired');
    assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 2);
    assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders').get().status, 'cancelled');

});

test('Stripe charges the discounted camera price and full shipping from the saved order', async t => {
    const f = setup(t);
    const create = await f.post('/api/admin/shop/codes', { code: 'SAVE15', kind: 'percent', value: 15 }, { Cookie: f.cookie });
    assert.equal(create.status, 201);
    const result = await f.post('/api/orders', { ...f.order, discount_code: 'save15' });
    assert.equal((await result.json()).order.total_cents, 134550);
    assert.equal((await f.checkout()).status, 200);
    assert.equal(f.creates[0].fields['line_items[0][price_data][unit_amount]'], '126650');
    assert.equal(f.creates[0].fields['line_items[1][price_data][unit_amount]'], '7900');
});

test('checkout withholds the secret for inconsistent totals and completed Sessions', async t => {
    const f = setup(t);
    assert.ok((await f.post('/api/orders', f.order)).ok);
    f.gateway.amountOffset = 1;
    const mismatch = await f.checkout();
    assert.equal(mismatch.status, 409);
    assert.equal((await mismatch.json()).client_secret, undefined);
    assert.equal(f.sqlite.prepare('SELECT stripe_session_id FROM shop_orders').get().stripe_session_id, null);
    f.gateway.amountOffset = 0;
    f.sessions.get('cs_test_1').amount_total = 156900;
    assert.ok((await f.checkout()).ok);
    Object.assign(f.sessions.get('cs_test_1'), { status: 'complete', payment_status: 'paid' });
    const completed = await f.checkout();
    assert.equal(completed.status, 409);
    assert.equal((await completed.json()).code, 'PAYMENT_PENDING');
    assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders').get().status, 'awaiting_payment');
    assert.equal(f.sessions.size, 1);
});

test('only a matching signed test webhook marks the order paid and queues one payment notification', async t => {
    const f = setup(t);
    assert.ok((await f.post('/api/orders', f.order)).ok);
    assert.ok((await f.checkout()).ok);
    const session = { ...f.sessions.get('cs_test_1'), status: 'complete', payment_status: 'paid' };
    const event = { id: 'evt_test_1', type: 'checkout.session.completed', livemode: false, data: { object: session } };
    function deliver(payload, signedPayload = payload) {
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = createHmac('sha256', f.env.STRIPE_WEBHOOK_SECRET).update(`${timestamp}.${signedPayload}`).digest('hex');
        return handleRequest(new Request(local + '/api/stripe/webhook', { method: 'POST', body: payload,
            headers: { 'Stripe-Signature': `t=${timestamp},v1=${signature}` } }), f.env);
    }
    const payload = JSON.stringify(event, null, 2);
    assert.equal((await deliver(payload, JSON.stringify(event))).status, 400);
    for (const changes of [{ livemode: true }, { currency: 'eur' }, { amount_total: 1 }, { id: 'cs_test_other' },
        { client_reference_id: crypto.randomUUID() }, { payment_status: 'unpaid' }, { mode: 'setup' }, { status: 'open' }]) {
        assert.ok((await deliver(JSON.stringify({ ...event, data: { object: { ...session, ...changes } } }))).ok);
    }
    assert.ok((await deliver(JSON.stringify({ ...event, livemode: true }))).ok);
    assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders').get().status, 'awaiting_payment');
    const countPaid = () => f.sqlite.prepare("SELECT COUNT(*) AS n FROM shop_customer_notifications WHERE step = 'paid'").get().n;
    assert.equal(countPaid(), 0);
    for (const response of await Promise.all([deliver(payload), deliver(payload)])) assert.ok(response.ok);
    assert.ok((await deliver(JSON.stringify({ ...event, id: 'evt_test_2', type: 'checkout.session.async_payment_succeeded' }))).ok);
    assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders').get().status, 'paid');
    assert.equal(countPaid(), 1);
    assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 1);
    assert.equal((await f.checkout()).status, 409);
});

test('explicit bank-only mode with test credentials issues bank receipts and never contacts Stripe', async t => {
    const origin = 'https://trydigishot.com';
    const f = setup(t, origin);
    f.env.BANK_TRANSFER_ENABLED = 'true';
    const config = await (await handleRequest(new Request(origin + '/api/shop/config'), f.env)).json();
    assert.equal(config.stripe_publishable_key, undefined);
    const response = await f.post('/api/orders', f.order);
    assert.ok(response.ok);
    const { order } = await response.json();
    assert.equal(order.payment_method, 'bank_transfer');
    assert.match(order.spayd, /^SPD\*1\.0/);
    assert.equal((await f.checkout()).status, 404);
    assert.equal((await f.post('/api/stripe/webhook', {})).status, 404);
    assert.equal(f.creates.length, 0);
});

test('enabling dev Stripe preserves existing QR orders and incomplete configuration leaves stock available', async t => {
    const f = setup(t);
    f.env.BANK_TRANSFER_ENABLED = 'true';
    f.env.STRIPE_CHECKOUT_ENABLED = 'false';
    const response = await f.post('/api/orders', f.order);
    assert.ok(response.ok);
    const original = (await response.json()).order;
    assert.match(original.spayd, /^SPD\*1\.0/);
    f.env.STRIPE_CHECKOUT_ENABLED = 'true';
    const receipt = await handleRequest(new Request(`${local}/api/orders/${f.order.request_id}`,
        { headers: { Authorization: `Bearer ${f.order.receipt_token}` } }), f.env);
    assert.deepEqual((await receipt.json()).order, original);
    assert.equal((await f.checkout()).status, 404);
    f.env.STRIPE_SECRET_KEY = 'sk_live_fixture';
    const config = await (await handleRequest(new Request(local + '/api/shop/config'), f.env)).json();
    assert.equal(config.enabled, false);
    assert.equal(config.stripe_publishable_key, undefined);
    assert.equal((await f.post('/api/orders', { ...f.order, request_id: crypto.randomUUID() })).status, 503);
    assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 1);
    assert.equal(f.creates.length, 0);
});

test('reconciliation releases reservations without sessions and records paid sessions after checkout is disabled', async t => {
    const f = setup(t);
    assert.equal((await f.post('/api/orders', f.order)).status, 201);
    assert.ok((await f.checkout()).ok);
    Object.assign(f.sessions.get('cs_test_1'), { status: 'complete', payment_status: 'paid' });
    const abandoned = { ...f.order, request_id: crypto.randomUUID() };
    assert.equal((await f.post('/api/orders', abandoned)).status, 201);
    f.env.STRIPE_CHECKOUT_ENABLED = 'false';
    f.sqlite.exec('UPDATE shop_orders SET stripe_expires_at = unixepoch() - 1');
    await reconcileStripeOrders(f.env);
    const rows = f.sqlite.prepare('SELECT status, stripe_payment_intent_id FROM shop_orders ORDER BY id').all();
    assert.equal(rows[0].status, 'paid');
    assert.equal(rows[0].stripe_payment_intent_id, 'pi_cs_test_1');
    assert.equal(rows[1].status, 'cancelled');
    assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 1);
});

test('authenticated full refunds remain idempotent after export and block normal re-export', async t => {
    const f = setup(t);
    assert.equal((await f.post('/api/orders', { ...f.order, packeta_point_id: '79', packeta_point_name: 'Praha' })).status, 201);
    assert.ok((await f.checkout()).ok);
    Object.assign(f.sessions.get('cs_test_1'), { status: 'complete', payment_status: 'paid' });
    f.sqlite.exec('UPDATE shop_orders SET stripe_expires_at = unixepoch() - 1');
    await reconcileStripeOrders(f.env);
    const exportOrder = () => f.post('/api/admin/shop/shipping/export', { ids: [1] }, { Cookie: f.cookie });
    assert.equal((await exportOrder()).status, 200);
    const path = '/api/admin/shop/orders/1/refund';
    assert.equal((await f.post(path, { confirm: 'REFUND' })).status, 401);
    assert.equal((await f.post(path, {}, { Cookie: f.cookie })).status, 400);
    const responses = await Promise.all([
        f.post(path, { confirm: 'REFUND' }, { Cookie: f.cookie }),
        f.post(path, { confirm: 'REFUND' }, { Cookie: f.cookie }),
    ]);
    assert.ok(responses.some(response => response.ok));
    assert.equal(f.refunds.size, 1);
    assert.equal(f.sqlite.prepare('SELECT stripe_refunded_cents FROM shop_orders').get().stripe_refunded_cents, 156900);
    assert.match(f.sqlite.prepare('SELECT credit_note_number FROM shop_orders').get().credit_note_number, /^D\d{9}$/);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM shop_customer_notifications WHERE step = 'credit_note'").get().n, 1);
    assert.equal((await exportOrder()).status, 409);
});

test('admin cancellation closes unpaid Stripe Checkout before releasing stock and can be retried', async t => {
    const f = setup(t);
    assert.ok((await f.post('/api/orders', f.order)).ok);
    assert.ok((await f.checkout()).ok);
    const path = '/api/admin/shop/orders/1/status';
    const body = { status: 'cancelled', previous: 'awaiting_payment' };
    const cancel = () => f.post(path, body, { Cookie: f.cookie });
    assert.equal((await f.post(path, body)).status, 401);

    f.gateway.expireFailure = 'unavailable';
    assert.equal((await cancel()).status, 503);
    assert.equal(f.sessions.get('cs_test_1').status, 'open');
    assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders').get().status, 'awaiting_payment');
    assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 1);

    f.gateway.expireFailure = null;
    const responses = await Promise.all([cancel(), cancel()]);
    assert.ok(responses.every(response => response.ok));
    assert.equal(f.sessions.get('cs_test_1').status, 'expired');
    assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders').get().status, 'cancelled');
    assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 2);
    assert.deepEqual(f.sqlite.prepare('SELECT reason, quantity_before, quantity_after FROM shop_stock_history WHERE order_id = 1 ORDER BY id')
        .all().map(row => [row.reason, row.quantity_before, row.quantity_after]), [['order', 2, 1], ['cancelled', 1, 2]]);
    assert.equal((await (await f.checkout()).json()).code, 'PAYMENT_EXPIRED');
});

test('admin cancellation preserves a Stripe payment that completes before Checkout expires', async t => {
    const f = setup(t);
    assert.ok((await f.post('/api/orders', f.order)).ok);
    assert.ok((await f.checkout()).ok);
    f.gateway.expireFailure = 'paid';

    const response = await f.post('/api/admin/shop/orders/1/status', { status: 'cancelled', previous: 'awaiting_payment' },
        { Cookie: f.cookie });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /payment completed/i);
    const order = f.sqlite.prepare('SELECT status, stripe_payment_intent_id FROM shop_orders').get();
    assert.equal(order.status, 'paid');
    assert.equal(order.stripe_payment_intent_id, 'pi_cs_test_1');
    assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 1);
    assert.equal(f.refunds.size, 0);
});

test('production live mode requires an explicit switch and accepts a paid webhook after rollback', async t => {
    const origin = 'https://trydigishot.com';
    const f = setup(t, origin);
    f.sqlite.exec("UPDATE shop_settings SET iban = 'CZ5855000000001265098001'");
    Object.assign(f.env, { STRIPE_SECRET_KEY: 'rk_live_fixture', VITE_STRIPE_PUBLISHABLE_KEY: 'pk_live_fixture' });
    const disabled = await f.post('/api/orders', { ...f.order, request_id: crypto.randomUUID() });
    assert.equal(disabled.status, 503);

    f.env.STRIPE_CHECKOUT_ENABLED = 'true';
    const qr = await f.post('/api/orders', { ...f.order, payment_method: 'bank_transfer' });
    assert.equal(qr.status, 400);
    const card = await f.post('/api/orders', { ...f.order, price_cents: 1, shipping_cents: 0 });
    assert.equal((await card.json()).order.total_cents, 156900);
    assert.ok((await f.checkout()).ok);
    f.env.STRIPE_CHECKOUT_ENABLED = 'false';
    delete f.env.VITE_STRIPE_PUBLISHABLE_KEY;
    const session = { ...f.sessions.get('cs_test_1'), status: 'complete', payment_status: 'paid' };
    const body = JSON.stringify({ livemode: true, type: 'checkout.session.completed', data: { object: session } });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', f.env.STRIPE_WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex');
    const event = await handleRequest(new Request(origin + '/api/stripe/webhook', { method: 'POST', body,
        headers: { 'Stripe-Signature': `t=${timestamp},v1=${signature}` } }), f.env);
    assert.ok(event.ok);
    assert.equal(f.sqlite.prepare("SELECT status FROM shop_orders WHERE payment_method = 'stripe'").get().status, 'paid');
});
