import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { handleRequest } from '../src/server/request-handler.ts';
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
        WAITLIST_POST_LIMITER: limiter, WAITLIST_GET_LIMITER: limiter, WAITLIST_RATE_LIMITER: { getByName: () => limiter },
        STRIPE_SECRET_KEY: 'sk_test_fixture', VITE_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
        STRIPE_CAMERA_PRICE_ID: 'price_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
    };
    const order = { request_id: crypto.randomUUID(), receipt_token: 'a'.repeat(64), name: 'Jan Novák',
        email: 'camera@example.test', phone: '+420777123456', street: 'Dlouhá 12', city: 'Praha', postal_code: '11000',
        country: 'CZ', variant: 'black', version: 1, accept_terms: true, 'cf-turnstile-response': 'fixture' };
    const sessions = new Map(), idempotency = new Map(), creates = [];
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
                sessions.set(id, { id, client_secret: `${id}_secret`, livemode: false, mode: 'payment',
                    client_reference_id: fields.client_reference_id, currency: 'czk', amount_total: 156900,
                    status: 'open', payment_status: 'unpaid' });
            }
            await new Promise(resolve => setImmediate(resolve));
            return Response.json(sessions.get(id));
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
    return { env, order, sessions, creates, sqlite: db.sqlite, post, checkout };
}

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
    assert.deepEqual(fields, { mode: 'payment', ui_mode: 'form', submit_type: 'auto', integration_identifier: 'custom_embedded_web_0001',
        billing_address_collection: 'auto', 'phone_number_collection[enabled]': 'false', 'automatic_tax[enabled]': 'false',
        'adaptive_pricing[enabled]': 'false', 'allowed_payment_method_types[0]': 'card',
        'line_items[0][price]': 'price_fixture', 'line_items[0][quantity]': '1',
        'line_items[1][quantity]': '1', 'line_items[1][price_data][currency]': 'czk',
        'line_items[1][price_data][product_data][name]': 'Shipping', 'line_items[1][price_data][unit_amount]': '7900',
        client_reference_id: f.order.request_id, return_url: local + '/return?session_id={CHECKOUT_SESSION_ID}' });
    const calls = f.creates.length;
    assert.deepEqual(await (await f.checkout()).json(), { client_secret: 'cs_test_1_secret' });
    assert.equal(f.creates.length, calls);
    f.sessions.get('cs_test_1').status = 'expired';
    const renewed = await Promise.all([f.checkout(), f.checkout()]);
    for (const response of renewed) assert.deepEqual(await response.json(), { client_secret: 'cs_test_2_secret' });
    assert.equal(f.sessions.size, 2);
    assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM shop_orders').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT stripe_session_id FROM shop_orders').get().stripe_session_id, 'cs_test_2');
});

test('checkout withholds the secret for inconsistent totals and completed Sessions', async t => {
    const f = setup(t);
    assert.ok((await f.post('/api/orders', f.order)).ok);
    f.sqlite.exec('UPDATE shop_orders SET price_cents = price_cents + 1');
    const mismatch = await f.checkout();
    assert.equal(mismatch.status, 409);
    assert.equal((await mismatch.json()).client_secret, undefined);
    assert.equal(f.sqlite.prepare('SELECT stripe_session_id FROM shop_orders').get().stripe_session_id, null);
    f.sqlite.exec('UPDATE shop_orders SET price_cents = price_cents - 1');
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

test('production with test credentials still issues bank receipts and never contacts Stripe', async t => {
    const origin = 'https://trydigishot.com';
    const f = setup(t, origin);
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
    delete f.env.STRIPE_CAMERA_PRICE_ID;
    const response = await f.post('/api/orders', f.order);
    assert.ok(response.ok);
    const original = (await response.json()).order;
    assert.match(original.spayd, /^SPD\*1\.0/);
    f.env.STRIPE_CAMERA_PRICE_ID = 'price_fixture';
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
