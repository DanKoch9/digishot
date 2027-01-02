import { PASSWORD_HASH, seedAdminSession } from './helpers/admin-session.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createDatabase } from './helpers/sqlite-d1.mjs';
import { handleShopAdmin } from '../src/server/routes/shop-admin.ts';
import { processOrderNotifications } from '../src/server/lib/order-notifications.ts';

const origin = 'https://dev.admin.trydigishot.com';
function setup(t) {
    const db = createDatabase();
    t.after(() => db.close());
    db.sqlite.exec("UPDATE shop_stock SET quantity = 10 WHERE variant = 'black'");
    const env = { DB: db.DB, ASSETS: { async fetch(url) {
        return new Response(readFileSync(new URL('../public' + new URL(url).pathname, import.meta.url)));
    } }, ENVIRONMENT: 'preview', EMAIL_ADMIN_TOKEN_DEV: PASSWORD_HASH };
    const cookie = seedAdminSession(db, env, origin);
    function insert(environment, overrides = {}) {
        const values = { request_id: crypto.randomUUID(), receipt_hash: 'a'.repeat(64), name: `${environment} customer`,
            email: `${environment}@example.com`, note: '', ...overrides };
        return Number(db.sqlite.prepare(`INSERT INTO shop_orders (request_id, receipt_hash, variant, name, email,
            phone, street, city, postal_code, country, note, price_cents, shipping_cents, iban, recipient,
            message_template, vs_prefix, constant_symbol, specific_symbol, due_date, environment)
            VALUES (?, ?, 'black', ?, ?, '+420777123456', 'Dlouhá 12', 'Praha', '11000', 'CZ', ?,
                149000, 7900, 'CZ5855000000001265098001', 'DigiShot', 'DigiShot {vs}', '26', '', '',
                '2026-12-01', ?)`).run(values.request_id, values.receipt_hash, values.name, values.email,
                    values.note, environment).lastInsertRowid);
    }
    function admin(path = 'orders', { method = 'GET', body, headers = {}, host = origin } = {}) {
        return handleShopAdmin(new Request(`${host}/api/admin/shop/${path}`, {
            method, headers: { Cookie: cookie, Origin: origin,
                'Content-Type': 'application/json', ...headers },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }), env);
    }
    return { ...db, env, insert, admin };
}

test('shop admin lists only its environment and explicitly limits returned order fields', async t => {
    const f = setup(t);
    const production = f.insert('production');
    const preview = f.insert('preview');
    f.sqlite.exec("ALTER TABLE shop_orders ADD COLUMN future_private_field TEXT DEFAULT 'private-future-data'");
    const response = await f.admin();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    const data = await response.json();
    assert.deepEqual(data.orders.map(order => order.id), [preview]);
    assert.notEqual(data.orders[0].id, production);
    assert.equal(data.orders[0].name, 'preview customer');
    assert.equal(data.orders[0].email, 'preview@example.com');
    assert.deepEqual(data.orders[0].payment, { number: 'DS-0000002', total_cents: 156900 });
    assert.deepEqual(Object.keys(data.orders[0]).sort(), [
        'id', 'variant', 'status', 'name', 'email', 'phone', 'street', 'city', 'postal_code', 'country', 'note',
        'packeta_point_id', 'packeta_point_name', 'packeta_packet_id', 'packeta_barcode', 'packeta_status', 'packeta_error', 'packeta_exported_at',
        'price_cents', 'shipping_cents', 'discount_code', 'discount_cents', 'variable_symbol', 'due_date', 'created_at',
        'invoice_number', 'invoice_issued_at', 'credit_note_number', 'credit_note_issued_at',
        'sale_date', 'delivery_date', 'proof_issued_at', 'can_issue_invoice',
        'notification_status', 'notification_error', 'payment', 'customer_emails', 'payment_method', 'has_stripe_session', 'stripe_refunded_cents', 'stripe_refund_status', 'stripe_disputed',
    ].sort());
    assert.doesNotMatch(JSON.stringify(data), /production customer|production@example|private-future-data/);
});

test('Stripe test orders use gateway confirmation and omit bank details from the notification queue', async t => {
    const f = setup(t);
    const id = f.insert('preview');
    f.sqlite.prepare("UPDATE shop_orders SET payment_method = 'stripe', stripe_session_id = 'cs_test_existing' WHERE id = ?").run(id);
    for (const status of ['paid', 'cancelled']) {
        const response = await f.admin(`orders/${id}/status`, { method: 'POST', body: { previous: 'awaiting_payment', status } });
        // A live session requires Stripe to confirm cancellation. This fixture has no gateway credentials.
        assert.equal(response.status, status === 'cancelled' ? 503 : 409);
        assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders WHERE id = ?').get(id).status, 'awaiting_payment');
    }
    const messages = [];
    Object.assign(f.env, { ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(message) {
        messages.push(message);
        return { messageId: String(messages.length) };
    } } });
    await processOrderNotifications(f.env);
    f.sqlite.prepare("UPDATE shop_orders SET status = 'paid' WHERE id = ?").run(id);
    await processOrderNotifications(f.env);
    assert.equal(messages.length, 3);
    for (const message of messages) {
        assert.match(message.subject, /^\[TEST\]/);
        assert.match(message.text, /Stripe/);
        assert.doesNotMatch(message.text, /IBAN|Variable symbol|Platební údaje|cs_test_existing/);
    }
    assert.match(messages.at(-1).text, /Stripe potvrdil platbu/);
});

test('shop admin cannot mutate or retry another environment even with its valid admin key', async t => {
    const f = setup(t);
    const production = f.insert('production');
    const preview = f.insert('preview');
    f.sqlite.exec("UPDATE shop_order_notifications SET status = 'failed'; UPDATE shop_customer_notifications SET status = 'failed'");
    assert.equal((await f.admin(`orders/${production}/status`, { method: 'POST',
        body: { previous: 'awaiting_payment', status: 'paid' } })).status, 409);
    for (const extra of [{}, { step: 'awaiting_payment' }]) {
        assert.equal((await f.admin(`orders/${production}/retry-email`, {
            method: 'POST', body: { confirm: 'RETRY', ...extra },
        })).status, 409);
    }
    assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders WHERE id = ?').get(production).status, 'awaiting_payment');
    assert.equal(f.sqlite.prepare('SELECT status FROM shop_order_notifications WHERE order_id = ?').get(production).status, 'failed');
    assert.equal(f.sqlite.prepare('SELECT status FROM shop_customer_notifications WHERE order_id = ?').get(production).status, 'failed');
    assert.equal((await f.admin(`orders/${preview}/status`, { method: 'POST',
        body: { previous: 'awaiting_payment', status: 'paid' } })).status, 200);
    assert.equal((await f.admin(`orders/${preview}/retry-email`, { method: 'POST', body: { confirm: 'RETRY' } })).status, 200);
});

test('shop admin rejects missing keys, public hosts and cross-origin mutations before reading orders', async t => {
    const f = setup(t);
    f.env.DB = { prepare() { assert.fail('Rejected requests must not query customer data'); } };
    assert.equal((await f.admin('orders', { headers: { Cookie: '' } })).status, 401);
    assert.equal((await f.admin('orders', { headers: { Cookie: 'Bearer wrong' } })).status, 401);
    assert.equal((await f.admin('orders', { headers: { Cookie: 'private-admin-token' } })).status, 401);
    assert.equal((await f.admin('orders', { headers: { Cookie: 'Basic private-admin-token' } })).status, 401);
    assert.equal((await f.admin('orders', { host: 'https://trydigishot.com' })).status, 403);
    assert.equal((await f.admin('orders', { host: 'https://admin.trydigishot.com' })).status, 403);
    for (const untrustedOrigin of ['', 'https://attacker.example']) {
        assert.equal((await f.admin('orders/1/status', { method: 'POST',
            body: { previous: 'awaiting_payment', status: 'paid' }, headers: { Origin: untrustedOrigin } })).status, 403);
    }
});

test('notification processing cannot send or change another environment’s queued customer data', async t => {
    const f = setup(t);
    const production = f.insert('production');
    const expired = f.insert('production', { email: 'expired@example.com' });
    const preview = f.insert('preview');
    f.sqlite.prepare("UPDATE shop_order_notifications SET status = 'sending', claimed_at = 0 WHERE order_id = ?").run(expired);
    f.sqlite.prepare("UPDATE shop_customer_notifications SET status = 'sending', claimed_at = 0 WHERE order_id = ?").run(expired);
    const deliveries = [];
    f.env.ORDER_SENDING_ENABLED = 'true';
    f.env.EMAIL = { async send(message) { deliveries.push(message); return { messageId: `accepted-${deliveries.length}` }; } };
    const result = await processOrderNotifications(f.env);
    assert.equal(result.accepted, 2);
    assert.equal(result.pending, 0);
    assert.equal(result.sending, 0);
    assert.equal(result.uncertain, 0);
    assert.deepEqual(deliveries.map(message => message.to).sort(), ['jan.michalek@trydigishot.com', 'preview@example.com']);
    assert.ok(deliveries.every(message => !/production customer|production@example|expired@example/.test(message.text)));
    for (const table of ['shop_order_notifications', 'shop_customer_notifications']) {
        assert.deepEqual({ ...f.sqlite.prepare(`SELECT status, attempts, error_code FROM ${table} WHERE order_id = ?`).get(production) },
            { status: 'pending', attempts: 0, error_code: null });
        assert.deepEqual({ ...f.sqlite.prepare(`SELECT status, attempts, error_code FROM ${table} WHERE order_id = ?`).get(expired) },
            { status: 'sending', attempts: 0, error_code: null });
        assert.equal(f.sqlite.prepare(`SELECT status FROM ${table} WHERE order_id = ?`).get(preview).status, 'sent');
    }
});

test('notification markup is escaped, recipients stay fixed, and provider errors do not expose customer data', async t => {
    const f = setup(t);
    f.insert('preview', { name: '<img src="https://attacker.example/collect">', note: '</div><script>steal()</script>&' });
    const deliveries = [];
    f.env.ORDER_SENDING_ENABLED = 'true';
    f.env.EMAIL = { async send(message) {
        deliveries.push(message);
        throw Object.assign(new Error('private-provider-detail: preview@example.com +420777123456'),
            { code: 'UNKNOWN_PRIVATE_preview@example.com' });
    } };
    const result = await processOrderNotifications(f.env);
    assert.equal(result.uncertain, 2);
    const owner = deliveries.find(message => message.to === 'jan.michalek@trydigishot.com');
    const customer = deliveries.find(message => message.to === 'preview@example.com');
    assert.deepEqual(owner.cc, ['support@trydigishot.com']);
    assert.equal(customer.cc, undefined);
    for (const message of deliveries) {
        assert.equal(message.replyTo, 'jan.michalek@trydigishot.com');
        assert.doesNotMatch(message.html, /<img|<script>/);
        assert.match(message.html, /&lt;img/);
    }
    for (const table of ['shop_order_notifications', 'shop_customer_notifications']) {
        assert.equal(f.sqlite.prepare(`SELECT error_code FROM ${table}`).get().error_code, 'SEND_OUTCOME_UNCERTAIN');
    }
    assert.doesNotMatch(JSON.stringify(await (await f.admin()).json()), /private-provider-detail|UNKNOWN_PRIVATE/);
});

test('admin APIs reject legacy bearer credentials and never fall back to production configuration', async t => {
    const f = setup(t);
    f.env.EMAIL_ADMIN_TOKEN = PASSWORD_HASH;
    const endpoints = ['/api/admin/shop/orders'];
    for (const path of endpoints) {
        const handler = handleShopAdmin;
        const request = (host, token) => new Request(host + path, {
            headers: { Authorization: 'Bearer ' + token },
        });
        // Invalid credentials must fail before either API queries its database.
        assert.equal((await handler(request(origin, f.env.EMAIL_ADMIN_TOKEN), f.env)).status, 401);
        const production = { ...f.env, ENVIRONMENT: 'production' };
        assert.equal((await handler(request('https://admin.trydigishot.com', f.env.EMAIL_ADMIN_TOKEN_DEV), production)).status, 401);
        const missingDev = { ...f.env, EMAIL_ADMIN_TOKEN_DEV: undefined };
        assert.equal((await handler(request(origin, f.env.EMAIL_ADMIN_TOKEN), missingDev)).status, 503);
    }
});
