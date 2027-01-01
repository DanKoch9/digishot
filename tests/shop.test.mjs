import { PASSWORD_HASH, seedAdminSession, DEV_SESSION_TOKEN } from './helpers/admin-session.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import { createDatabase } from './helpers/sqlite-d1.mjs';
import { handleRequest } from '../src/server/request-handler.ts';
import { processOrderNotifications } from '../src/server/lib/order-notifications.ts';
import { customerOrderMessage } from '../src/server/lib/order-email-template.ts';
import { splitCustomerName } from '../src/server/lib/packeta.ts';
import { buildInvoicePdf, buildInvoicesCsv } from '../src/server/lib/invoice.ts';
import { buildOrderMime } from '../src/server/lib/order-mime.ts';
import { validIban, validateSettings, paymentDetails, shopAvailability } from '../src/server/lib/shop.ts';
import { formatShopCountdown, shopOpeningDelay, shopOpeningMessage } from '../public/shop-opening.js';
import { QrCode } from '../public/lib/qrcodegen.js';
import { receiptView } from '../public/order/receipt.js';
import { verifyPaymentDraft } from '../src/server/lib/order-draft.ts';

const iban = 'CZ5855000000001265098001';
const token = 'a'.repeat(64);
const local = 'http://localhost:8787';
function setup(t, databaseOptions) {
  const db = createDatabase(databaseOptions); t.after(() => db.close());
  db.sqlite.prepare(`UPDATE shop_settings SET enabled = 1, iban = ?, recipient = 'DigiShot',
    shipping_cents = 7900, vs_prefix = '26' WHERE id = 1`).run(iban);
  db.sqlite.exec('UPDATE shop_stock SET quantity = 100');
  const env = { DB: db.DB, ASSETS: { async fetch(url) {
    return new Response(readFileSync(new URL('../public' + new URL(url).pathname, import.meta.url)));
  } }, ENVIRONMENT: 'local', BANK_TRANSFER_ENABLED: 'true', ALLOWED_ORIGINS: local, TURNSTILE_HOSTNAMES: 'localhost',
    TURNSTILE_SECRET: 'fixture-secret', TURNSTILE_SITEKEY: 'fixture-sitekey', EMAIL_ADMIN_TOKEN_DEV: PASSWORD_HASH };
  const cookie = seedAdminSession(db, env, local);
  const previewCookie = seedAdminSession(db, { ...env, ENVIRONMENT: 'preview' }, 'https://dev.admin.trydigishot.com', DEV_SESSION_TOKEN);
  let verifications = 0;
  t.mock.method(globalThis, 'fetch', async () => { verifications++; return Response.json({ success: true, hostname: 'localhost', action: 'camera_order' }); });
  function body(overrides = {}) {
    return { request_id: crypto.randomUUID(), receipt_token: token, name: 'Jan Novák', email: 'jan@example.com',
      phone: '+420 777 123 456', street: 'Dlouhá 12', city: 'Praha', postal_code: '110 00', country: 'CZ',
      variant: 'black', note: '', accept_terms: true, version: 1, 'cf-turnstile-response': 'valid', ...overrides };
  }
  function post(body, headers = {}) {
    return handleRequest(new Request(`${local}/api/orders`, { method: 'POST',
      headers: { Origin: local, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }), env);
  }
  function admin(path, method = 'GET', body, headers = {}) {
    return handleRequest(new Request(`${local}/api/admin/shop/${path}`, { method,
      headers: { Origin: local, Cookie: cookie, 'Content-Type': 'application/json', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}) }), env);
  }
  function previewAdmin(path, method = 'GET', body, headers = {}) {
    const origin = 'https://dev.admin.trydigishot.com';
    return handleRequest(new Request(`${origin}/api/admin/shop/${path}`, { method,
      headers: { Origin: origin, Cookie: previewCookie, 'Content-Type': 'application/json', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}) }), { ...env, ENVIRONMENT: 'preview' });
  }
  return { ...db, env, body, post, admin, previewAdmin, verifications: () => verifications };
}

test('Prague launch blocks new orders until exactly 18:00 and preserves receipts and the manual pause', async t => {
  const f = setup(t), body = f.body();
  f.env.SHOP_OPENS_AT = '2026-11-20T18:00:00+01:00';
  let now = Date.parse(f.env.SHOP_OPENS_AT) - 1;
  t.mock.method(Date, 'now', () => now);
  const config = () => handleRequest(new Request(`${local}/api/shop/config`), f.env).then(r => r.json());
  const before = await config();
  assert.equal(before.enabled, false);
  assert.equal(before.opens_at, '2026-11-20T17:00:00.000Z');
  assert.equal(before.server_time, '2026-11-20T16:59:59.999Z');
  const blocked = await f.post(body);
  assert.equal(blocked.status, 503); assert.equal((await blocked.json()).code, 'SHOP_NOT_OPEN');
  assert.equal(f.verifications(), 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 0);
  now++;
  assert.equal((await config()).enabled, true);
  assert.equal((await config()).opens_at, null);
  const accepted = await f.post(body); assert.equal(accepted.status, 201);
  const { order } = await accepted.json();
  f.sqlite.exec('UPDATE shop_settings SET enabled = 0');
  assert.equal((await config()).enabled, false);
  assert.equal((await f.post(f.body())).status, 503);
  assert.deepEqual((await (await f.post(body)).json()).order, order);
});

test('invalid launch settings fail closed and browser timing uses the server clock and Prague timezone', t => {
  const now = Date.parse('2026-11-20T16:59:59.000Z');
  assert.equal(shopAvailability(1, undefined, now).enabled, true);
  assert.equal(shopAvailability(1, 'invalid', now).enabled, false);
  assert.equal(shopAvailability(0, undefined, now).enabled, false);
  const config = shopAvailability(1, '2026-11-20T17:00:00Z', now);
  t.mock.method(Date, 'now', () => Date.parse('2040-01-01T00:00:00Z'));
  assert.equal(shopOpeningDelay(config), 1250);
  assert.equal(shopOpeningDelay({ ...config, enabled: true }), null);
  assert.equal(shopOpeningDelay({ ...config, opens_at: null }), null);
  assert.equal(shopOpeningDelay({ ...config, server_time: 'invalid' }), null);
  for (const lang of ['cz', 'en']) assert.match(shopOpeningMessage(config.opens_at, lang), /18:00/);
});

test('launch countdown keeps the last second visible and stops at zero', () => {
  assert.equal(formatShopCountdown(3_661_000), '01:01:01');
  assert.equal(formatShopCountdown(999), '00:00:01');
  assert.equal(formatShopCountdown(0), '00:00:00');
  assert.equal(formatShopCountdown(-1000), '00:00:00');
});

test('checkout commits a single camera, immutable bank details and one notification; retries use the same order', async t => {
  const f = setup(t), body = f.body({ price_cents: 1, shipping_cents: -1 });
  const first = await f.post(body); assert.equal(first.status, 201);
  const { order } = await first.json();
  assert.equal(order.total_cents, 156900); assert.equal(order.currency, 'CZK');
  assert.equal(order.status, 'awaiting_payment'); assert.equal(order.variant, 'black');
  assert.equal(order.variable_symbol, '0000001'); assert.equal(order.iban, iban);
  assert.equal(order.number, `DS-${order.variable_symbol}`);
  assert.match(order.spayd, /^SPD\*1\.0\*ACC:CZ5855000000001265098001\*AM:1569\.00\*CC:CZK\*/);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_order_notifications').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_customer_notifications').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM waitlist_signups').get().n, 0);
  assert.equal(f.sqlite.prepare('SELECT postal_code FROM shop_orders').get().postal_code, '11000');
  assert.equal(f.sqlite.prepare('SELECT receipt_hash FROM shop_orders').get().receipt_hash.length, 64);
  assert.notEqual(f.sqlite.prepare('SELECT receipt_hash FROM shop_orders').get().receipt_hash, token);
  f.sqlite.exec('UPDATE shop_settings SET price_cents = 200000, shipping_cents = 20000, enabled = 0, version = version + 1');
  const retry = await f.post(body); assert.equal(retry.status, 200); assert.deepEqual((await retry.json()).order, order);
  assert.equal(f.verifications(), 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 1);
  assert.equal((await f.post({ ...body, receipt_token: 'b'.repeat(64) })).status, 409);
});

test('new payment references follow order IDs even across concurrent checkout retries', async t => {
  const f = setup(t), body = f.body();
  const [a, b] = await Promise.all([f.post(body), f.post(body)]);
  assert.equal((await a.json()).order.variable_symbol, '0000001');
  assert.equal((await b.json()).order.variable_symbol, '0000001');
  const next = await f.post(f.body());
  assert.equal((await next.json()).order.variable_symbol, '0000002');
});

test('disabling bank transfer hides saved payment details and blocks claims and email instructions', async t => {
  const f = setup(t), body = f.body();
  assert.equal((await f.post(body)).status, 201);
  delete f.env.BANK_TRANSFER_ENABLED;
  const url = local + '/api/orders/' + body.request_id;
  const headers = { Authorization: 'Bearer ' + body.receipt_token, Origin: local };
  for (const response of [await handleRequest(new Request(url, { headers }), f.env), await f.post(body)]) {
    const { order } = await response.json();
    assert.equal(order.status, 'awaiting_payment');
    assert.equal(order.spayd, undefined);
    assert.equal(order.iban, undefined);
    const view = receiptView(order, 'en');
    assert.equal(view.payable, false);
    assert.match(view.status, /unavailable/);
  }
  const claim = await handleRequest(new Request(url + '/claim-payment', { method: 'POST', headers }), f.env);
  assert.equal(claim.status, 409);
  const saved = f.sqlite.prepare('SELECT * FROM shop_orders WHERE id = 1').get();
  assert.equal(saved.status, 'awaiting_payment');
  const email = await customerOrderMessage(f.env, saved, 'awaiting_payment');
  assert.doesNotMatch(email.text, /IBAN|CZ585500|Zaplať prosím/);
  assert.equal((await f.post(f.body())).status, 503);
});

test('receipt requires the secret and shop config rejects foreign hosts', async t => {
  const f = setup(t), body = f.body(); await f.post(body);
  const url = `${local}/api/orders/${body.request_id}`;
  assert.equal((await handleRequest(new Request(url), f.env)).status, 404);
  assert.equal((await handleRequest(new Request(url, { headers: { Authorization: `Bearer ${'b'.repeat(64)}` } }), f.env)).status, 404);
  const res = await handleRequest(new Request(url, { headers: { Authorization: `Bearer ${token}` } }), f.env);
  assert.equal(res.status, 200);
  assert.equal((await handleRequest(new Request('https://evil.example/api/shop/config'), { ...f.env, ENVIRONMENT: 'production' })).status, 403);
});

test('public creation, retry and receipt queries read and return only payment fields', async t => {
  const queries = [];
  const f = setup(t, { beforeExecute: query => queries.push(query) });
  const body = f.body({ note: 'private customer note' });
  const responses = [await f.post(body), await f.post(body), await handleRequest(new Request(
    `${local}/api/orders/${body.request_id}`, { headers: { Authorization: `Bearer ${token}` } }), f.env)];
  for (const response of responses) {
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
    const data = await response.json();
    assert.deepEqual(Object.keys(data.order).sort(), ['number', 'variant', 'status', 'price_cents', 'shipping_cents',
      'total_cents', 'currency', 'iban', 'recipient', 'variable_symbol', 'constant_symbol', 'specific_symbol',
      'due_date', 'message', 'spayd', 'test', 'payment_method'].sort());
    const output = JSON.stringify(data);
    for (const value of [body.name, body.email, body.phone, body.street, body.city, body.note, body.request_id, body.receipt_token]) {
      assert.equal(output.includes(value), false);
    }
  }
  const selects = queries.filter(query => /^SELECT[\s\S]*FROM shop_orders\b/.test(query));
  assert.equal(selects.length, 4);
  for (const query of selects) {
    const projection = query.split(/FROM shop_orders\b/)[0];
    assert.doesNotMatch(projection, /\*|\b(?:name|email|phone|street|city|postal_code|country|note|request_id|language)\b/);
  }
});

test('receipt credentials cannot authorize a different order or a different deployment', async t => {
  const f = setup(t), first = f.body(), second = f.body({ receipt_token: 'b'.repeat(64) });
  await f.post(first); await f.post(second);
  const url = `${local}/api/orders/${first.request_id}`;
  for (const authorization of ['', token, `Basic ${token}`, `Bearer ${second.receipt_token}`, `Bearer ${token} extra`]) {
    const response = await handleRequest(new Request(url, { headers: { Authorization: authorization } }), f.env);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Order not found' });
  }
  assert.equal((await handleRequest(new Request(`${url}?receipt_token=${token}`), f.env)).status, 404);
  f.sqlite.prepare("UPDATE shop_orders SET environment = 'preview' WHERE request_id = ?").run(first.request_id);
  assert.equal((await handleRequest(new Request(url, { headers: { Authorization: `Bearer ${token}` } }), f.env)).status, 404);
  const retry = await f.post(first);
  assert.equal(retry.status, 409);
  assert.equal('order' in await retry.json(), false);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 2);
});

test('checkout parsing rejects misleading media types and malformed UTF-8 without persisting customer details', async t => {
  const f = setup(t);
  for (const mediaType of ['application/jsonp', 'application/json-extra', 'text/plain', '']) {
    assert.equal((await f.post(f.body(), { 'Content-Type': mediaType })).status, 400);
  }
  const raw = new TextEncoder().encode(JSON.stringify(f.body({ name: 'bad_utf8_marker' })));
  raw[new TextDecoder().decode(raw).indexOf('bad_utf8_marker')] = 255;
  const invalid = await handleRequest(new Request(`${local}/api/orders`, { method: 'POST',
    headers: { Origin: local, 'Content-Type': 'application/json' }, body: raw }), f.env);
  assert.equal(invalid.status, 400);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 0);
  assert.equal((await f.post(f.body(), { 'Content-Type': 'Application/JSON; charset=utf-8' })).status, 201);
});

test('checkout errors keep customer data and database diagnostics out of responses and logs', async t => {
  const f = setup(t), body = f.body({ note: 'private customer note' }), logs = [];
  t.mock.method(console, 'error', (...args) => logs.push(args));
  f.env.DB = { prepare() { throw new Error(JSON.stringify(body)); } };
  const response = await f.post(body);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'Orders are temporarily unavailable. Please try again.' });
  assert.deepEqual(logs, [['{"event":"order_request_failed"}']]);
});

test('public checkout and receipt rate limits fail closed before accessing customer records', async t => {
  const queries = [], f = setup(t, { beforeExecute: query => queries.push(query) });
  const goodNative = { limit: async () => ({ success: true }) };
  const shared = (limit, limitDaily = async () => ({ success: true, retryAfter: 60 })) => ({ getByName: () => ({ limit, limitDaily }) });
  const cases = [
    { status: 503 },
    { status: 503, SHOP_RATE_LIMITER: shared(async () => { throw new Error('unavailable'); }) },
    { status: 429, SHOP_RATE_LIMITER: shared(async () => ({ success: false })) },
    { status: 429, SHOP_RATE_LIMITER: shared(async () => ({ success: true })), native: { limit: async () => ({ success: false }) } },
  ];
  t.mock.method(console, 'error', () => {});
  queries.length = 0;
  for (const scenario of cases) {
    const env = { ...f.env, ENVIRONMENT: 'production', ALLOWED_ORIGINS: 'https://trydigishot.com',
      SHOP_RATE_LIMITER: scenario.SHOP_RATE_LIMITER,
      SHOP_POST_LIMITER: scenario.native ?? goodNative, SHOP_GET_LIMITER: scenario.native ?? goodNative };
    for (const [path, method] of [['/api/orders', 'POST'], ['/api/shop/config', 'GET'], [`/api/orders/${crypto.randomUUID()}`, 'GET']]) {
      const response = await handleRequest(new Request(`https://trydigishot.com${path}`, { method,
        headers: { Origin: 'https://trydigishot.com', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(method === 'POST' ? { body: JSON.stringify(f.body()) } : {}) }), env);
      assert.equal(response.status, scenario.status);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
  }
  assert.equal(queries.length, 0);
  assert.equal(f.verifications(), 0);
});

test('invalid shipping, missing consent, stale prices and failed verification never create orders', async t => {
  const f = setup(t);
  for (const invalid of [{ country: 'AT' }, { city: '' }, { postal_code: '123456' }, { variant: 'unknown' },
    { accept_terms: false }, { email: 'bad@' }, { name: '\n' }, { phone: 'abcdefghijk' }, { quantity: 2, country: 'US' }, { language: 'xx' }, { language: ['en'] }]) {
    assert.equal((await f.post(f.body(invalid))).status, 400, JSON.stringify(invalid));
  }
  const changed = await f.post(f.body({ version: 0 })); assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, 'PRICE_CHANGED');
  assert.equal((await f.post(f.body({ 'cf-turnstile-response': '' }))).status, 400);
  assert.equal((await f.post(f.body(), { Origin: 'https://evil.example' })).status, 403);
  const oversized = await f.post(f.body({ note: 'x'.repeat(9000) })); assert.equal(oversized.status, 400);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_order_notifications').get().n, 0);
});

test('the SQL trigger rolls back an order if notification persistence fails', async t => {
  const f = setup(t);
  f.sqlite.exec(`CREATE TRIGGER fail_notification BEFORE INSERT ON shop_order_notifications
    BEGIN SELECT RAISE(ABORT, 'fixture'); END;`);
  assert.equal((await f.post(f.body())).status, 503);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 0);
  assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 100);
});

test('restocking adds units once per version and public stock caps the exact count', async t => {
  const f = setup(t);
  f.sqlite.exec('UPDATE shop_stock SET quantity = 0');
  const restock = (body, headers) => f.admin('stock/restock', 'POST', body, headers);
  const update = { variant: 'black', quantity: 8, version: 0 };
  assert.equal((await f.admin('stock', 'GET', null, { Cookie: '' })).status, 401);
  assert.equal((await restock(update, { Cookie: '' })).status, 401);
  assert.equal((await restock(update, { Origin: 'https://evil.example' })).status, 403);
  for (const quantity of [0, -1, 1.5, '8', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await restock({ ...update, quantity })).status, 400);
  }
  assert.equal((await restock({ ...update, variant: 'unknown' })).status, 400);
  assert.deepEqual((await (await restock(update)).json()).item, { variant: 'black', quantity: 8, version: 1 });
  assert.equal((await restock(update)).status, 409);
  assert.equal((await f.post(f.body())).status, 201);
  assert.deepEqual((await (await restock({ ...update, quantity: 3, version: 1 })).json()).item,
    { variant: 'black', quantity: 10, version: 2 });
  await restock({ variant: 'purple', quantity: 5, version: 0 });
  const config = await handleRequest(new Request(`${local}/api/shop/config`), f.env).then(r => r.json());
  assert.equal(config.total_stock, 15);
  assert.deepEqual(config.stock, { black: 6, blush: 0, brown: 0, purple: 5, white: 0 });
  const { stock } = await f.admin('stock').then(r => r.json());
  assert.equal(stock.find(item => item.variant === 'black').quantity, 10);
});

test('setting available stock guards against intervening orders and records only successful changes', async t => {
  const f = setup(t);
  const set = body => f.admin('stock/set', 'POST', body);
  const correction = { variant: 'black', quantity: 0, expected_quantity: 100, version: 0 };
  assert.equal((await f.admin('stock/history', 'GET', null, { Cookie: '' })).status, 401);
  assert.equal((await f.admin('stock/set', 'POST', correction, { Cookie: '' })).status, 401);
  for (const quantity of [-1, 1.5, '0', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await set({ ...correction, quantity })).status, 400);
  }
  assert.equal((await set({ ...correction, expected_quantity: undefined })).status, 400);
  const order = f.body();
  assert.equal((await f.post(order)).status, 201);
  assert.equal((await f.post(order)).status, 200);
  assert.equal((await set(correction)).status, 409);
  assert.deepEqual((await (await set({ ...correction, expected_quantity: 99 })).json()).item,
    { variant: 'black', quantity: 0, version: 1 });
  assert.equal((await f.post(f.body())).status, 409);
  assert.equal((await set({ ...correction, expected_quantity: 0, quantity: 5 })).status, 409);
  assert.equal((await set({ ...correction, expected_quantity: 0, quantity: 5, version: 1 })).status, 200);
  assert.equal((await f.admin('stock/restock', 'POST', { variant: 'black', quantity: 2, version: 2 })).status, 200);
  const { history, next_before } = await (await f.admin('stock/history')).json();
  assert.equal(next_before, null);
  assert.deepEqual(history.filter(h => h.variant === 'black').map(h => [h.reason, h.quantity_before, h.quantity_after, h.order_number]), [
    ['restock', 5, 7, null], ['set', 0, 5, null], ['set', 99, 0, null], ['order', 100, 99, 'DS-0000001'], ['opening', null, 0, null],
  ]);
  const older = await (await f.admin(`stock/history?before=${history[2].id}`)).json();
  assert.deepEqual(older.history, history.slice(3));
});

test('concurrent orders can buy the last unit only once and the winner can retry', async t => {
  const f = setup(t);
  f.sqlite.exec("UPDATE shop_stock SET quantity = 1 WHERE variant = 'black'");
  const bodies = [f.body(), f.body()];
  const results = await Promise.all(bodies.map(body => f.post(body)));
  assert.deepEqual(results.map(response => response.status).sort(), [201, 409]);
  const old = await results.find(response => response.status === 201).json();
  assert.equal((await results.find(response => response.status === 409).json()).code, 'OUT_OF_STOCK');
  const retry = await f.post(bodies[results.findIndex(response => response.status === 201)]);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), old);
  assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 0);
  assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'purple'").get().quantity, 100);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_order_notifications').get().n, 1);
});

test('admin enforces authentication, same-origin writes, valid bank details and optimistic settings updates', async t => {
  const f = setup(t);
  assert.equal((await f.admin('settings', 'GET', null, { Cookie: 'digishot-admin-local=wrong' })).status, 401);
  assert.equal((await f.admin('settings', 'PUT', {}, { Origin: 'https://evil.example' })).status, 403);
  const { settings } = await (await f.admin('settings')).json();
  assert.equal((await f.admin('settings', 'PUT', { ...settings, iban: 'CZ00123' })).status, 400);
  assert.equal((await f.admin('settings', 'PUT', { ...settings, vs_prefix: '01' })).status, 400);
  assert.equal((await f.admin('settings', 'PUT', { ...settings, price_cents: 1490.5 })).status, 400);
  const saved = await f.admin('settings', 'PUT', { ...settings, price_cents: 159000, message_template: 'CAMERA {order} {vs}' });
  assert.equal(saved.status, 200); assert.equal((await saved.json()).settings.version, 2);
  assert.equal((await f.admin('settings', 'PUT', settings)).status, 409);
  const config = await (await handleRequest(new Request(`${local}/api/shop/config`), f.env)).json();
  assert.equal(config.price_cents, 159000); assert.equal('iban' in config, false);
});

test('order status changes are admin-only and require the current state', async t => {
  const f = setup(t), body = f.body(); await f.post(body);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'exported' })).status, 400);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' })).status, 200);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' })).status, 409);
  const list = await (await f.admin('orders')).json();
  assert.equal(list.orders[0].status, 'paid'); assert.equal('receipt_hash' in list.orders[0], false);
  assert.equal(list.orders[0].name, 'Jan Novák');
});

test('admin order lists separate cancelled orders before pagination and retain environment isolation', async t => {
  const f = setup(t);
  for (let i = 0; i < 55; i++) assert.equal((await f.post(f.body())).status, 201);
  f.sqlite.exec("UPDATE shop_orders SET status = 'cancelled' WHERE id <= 51");
  f.sqlite.exec("UPDATE shop_orders SET status = 'claimed_payment' WHERE id = 52");
  f.sqlite.exec("UPDATE shop_orders SET status = 'paid', packeta_exported_at = CURRENT_TIMESTAMP WHERE id = 53");
  f.sqlite.exec("UPDATE shop_orders SET status = 'paid' WHERE id = 54");
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview' WHERE id = 55");
  const main = await (await f.admin('orders')).json();
  assert.deepEqual(main.orders.map(order => order.id), [54, 53, 52]);
  assert.equal(main.next_before, null);
  for (const [status, ids] of [['awaiting_payment', []], ['claimed_payment', [52]], ['paid', [54]], ['exported', [53]]]) {
    const filtered = await (await f.admin(`orders?status=${status}`)).json();
    assert.deepEqual(filtered.orders.map(order => order.id), ids);
  }
  assert.equal((await f.admin('orders?status=unknown')).status, 400);
  const cancelled = await (await f.admin('orders?status=cancelled')).json();
  assert.equal(cancelled.orders.length, 50);
  assert.ok(cancelled.orders.every(order => order.status === 'cancelled'));
  assert.equal(cancelled.next_before, 2);
  const older = await (await f.admin(`orders?status=cancelled&before=${cancelled.next_before}`)).json();
  assert.deepEqual(older.orders.map(order => order.id), [1]);
  assert.equal(older.next_before, null);
  const preview = await (await f.previewAdmin('orders?status=cancelled')).json();
  assert.deepEqual(preview.orders, []);
});

test('owner email goes to Jan with support CC; concurrent processors send each owner/customer email once', async t => {
  const f = setup(t); await f.post(f.body({ note: '<script>hello</script>' }));
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const emails = [], env = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(message) {
    emails.push(message); return { messageId: 'accepted-1' };
  } } };
  await Promise.all([processOrderNotifications(env), processOrderNotifications(env)]);
  assert.equal(emails.length, 2);
  const owner = emails.find(email => email.to === 'jan.michalek@trydigishot.com');
  assert.deepEqual(owner.cc, ['support@trydigishot.com']);
  assert.match(owner.subject, /^\[TEST\] DigiShot order DS-0000001/);
  assert.match(owner.text, /Jan Novák[\s\S]*Dlouhá 12[\s\S]*11000 Praha/);
  assert.match(owner.text, /1569\.00 CZK/); assert.doesNotMatch(owner.html, /<script>/);
  const customer = emails.find(email => email.to === 'jan@example.com');
  assert.deepEqual(Buffer.from(customer.attachments[0].content), readFileSync(new URL('../public/terms/2027-01-01-cz.pdf', import.meta.url)));
  assert.equal(customer.attachments[0].filename, 'obchodni-podminky-2027-01-01.pdf');
  assert.equal(owner.attachments, undefined);
  assert.equal(customer.cc, undefined); assert.equal(customer.language, 'cs');
  assert.match(customer.text, /Platební údaje:[\s\S]*0000001/);
  assert.match(customer.text, /TESTOVACÍ OBJEDNÁVKA — Neposílej peníze/);
  assert.doesNotMatch(customer.html, /<script>/);
  assert.equal(f.sqlite.prepare('SELECT status FROM shop_order_notifications').get().status, 'sent');
  assert.equal(f.sqlite.prepare('SELECT status FROM shop_customer_notifications').get().status, 'sent');
  await processOrderNotifications(env); assert.equal(emails.length, 2);
});

test('customer receives distinct awaiting and paid emails in their checkout language', async t => {
  const f = setup(t), body = f.body({ language: 'en' }); await f.post(body);
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const emails = [], env = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(message) {
    emails.push(message); return { messageId: `accepted-${emails.length}` };
  } } };
  const first = await processOrderNotifications(env);
  assert.equal(first.accepted, 2); assert.equal(first.pending, 0);
  assert.equal((await f.previewAdmin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' })).status, 200);
  await processOrderNotifications(env);
  f.sqlite.exec("UPDATE shop_orders SET environment = 'local'");
  assert.equal((await f.post(body)).status, 200);
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  await processOrderNotifications(env);
  const updates = emails.filter(email => email.to === body.email);
  assert.equal(updates.length, 2); assert.ok(updates.every(email => email.language === 'en' && !email.cc));
  assert.match(updates[1].text, /Estimated delivery: 3–5 working days from receipt of your order/);
  assert.match(updates[0].subject, /awaiting payment/); assert.match(updates[0].text, /Payment details:/);
  assert.match(updates[1].text, /received your payment/); assert.doesNotMatch(updates[1].text, /Payment details:|Pay by:/);
  const list = await (await f.previewAdmin('orders')).json();
  assert.deepEqual(list.orders[0].customer_emails.map(job => [job.step, job.status]), [
    ['awaiting_payment', 'sent'], ['paid', 'sent'],
  ]);
});

test('delayed processing skips stale payment requests but preserves invoices after export', async t => {
  const f = setup(t); await f.post(f.body());
  await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' });
  f.sqlite.exec("UPDATE shop_orders SET packeta_exported_at = CURRENT_TIMESTAMP WHERE id = 1");
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const emails = [], env = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(message) {
    emails.push(message); return { messageId: 'accepted' };
  } } };
  await processOrderNotifications(env);
  const buyer = emails.filter(email => email.to === 'jan@example.com');
  assert.equal(buyer.length, 1);
  assert.match(buyer[0].attachments[0].filename, /^faktura-/);
  assert.doesNotMatch(buyer[0].text, /Připravujeme|Odhad doručení|Platební údaje/);
  assert.deepEqual(f.sqlite.prepare('SELECT step, status FROM shop_customer_notifications ORDER BY id').all().map(row => [row.step, row.status]), [
    ['awaiting_payment', 'skipped'], ['paid', 'sent'],
  ]);
  assert.equal((await f.previewAdmin('orders/1/retry-email', 'POST', { confirm: 'RETRY', step: 'awaiting_payment' })).status, 409);
});

test('customer queue failure rolls back checkout and status changes atomically', async t => {
  const f = setup(t);
  f.sqlite.exec(`CREATE TRIGGER fail_customer BEFORE INSERT ON shop_customer_notifications BEGIN SELECT RAISE(ABORT, 'fixture'); END;`);
  assert.equal((await f.post(f.body())).status, 503);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_order_notifications').get().n, 0);
  f.sqlite.exec('DROP TRIGGER fail_customer'); await f.post(f.body());
  f.sqlite.exec(`CREATE TRIGGER fail_customer BEFORE INSERT ON shop_customer_notifications BEGIN SELECT RAISE(ABORT, 'fixture'); END;`);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' })).status, 503);
  assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders').get().status, 'awaiting_payment');
  assert.equal(f.sqlite.prepare('SELECT status FROM shop_customer_notifications').get().status, 'pending');
});

test('customer delivery failure stays independent of owner mail and admin reports real results', async t => {
  const f = setup(t); await f.post(f.body()); f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const env = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(message) {
    if (message.to === 'jan@example.com') throw Object.assign(new Error('suppressed'), { code: 'E_RECIPIENT_SUPPRESSED' });
    return { messageId: 'accepted-owner' };
  } } };
  const result = await processOrderNotifications(env);
  assert.equal(result.accepted, 1); assert.equal(result.failed, 1);
  assert.equal(f.sqlite.prepare('SELECT status FROM shop_order_notifications').get().status, 'sent');
  assert.equal(f.sqlite.prepare('SELECT error_code FROM shop_customer_notifications').get().error_code, 'E_RECIPIENT_SUPPRESSED');
  assert.equal((await f.previewAdmin('orders/1/retry-email', 'POST', { confirm: 'RETRY', step: 'paid' })).status, 409);
  assert.equal((await f.previewAdmin('orders/1/retry-email', 'POST', { confirm: 'RETRY', step: 'awaiting_payment' })).status, 200);
  const processed = await (await f.previewAdmin('process-emails', 'POST', {})).json();
  assert.equal(processed.emails.enabled, false); assert.equal(processed.emails.accepted, 0); assert.equal(processed.emails.pending, 1);
});

test('receipt keeps the camera, totals and reference after payment while removing payment actions', () => {
  const order = { variant: 'black', price_cents: 149000, shipping_cents: 7900, total_cents: 156900,
    payment_method: 'bank_transfer', spayd: 'SPD*1.0', iban, recipient: 'DigiShot', variable_symbol: '260000001', due_date: '2026-12-01', message: 'DIGISHOT 260000001' };
  const waiting = receiptView({ ...order, status: 'awaiting_payment' }, 'en', '2026-11-19');
  assert.equal(waiting.payable, true);
  for (const status of ['paid', 'cancelled']) {
    const view = receiptView({ ...order, status }, 'en', '2026-11-19');
    assert.equal(view.payable, false); assert.deepEqual(view.details, waiting.details);
    assert.ok(view.details.some(([key, value]) => key === 'product' && value === 'DigiShot Noir'));
    assert.ok(view.details.some(([key, value]) => key === 'vs' && value === '260000001'));
  }
  assert.equal(receiptView({ ...order, status: 'awaiting_payment' }, 'cz', '2026-12-02').payable, false);
});

test('known mail throttling retries, ambiguous delivery requires review, and disabled sending preserves jobs', async t => {
  const f = setup(t); await f.post(f.body()); f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const env = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'false', EMAIL: { async send() {
    throw Object.assign(new Error('limited'), { code: 'E_RATE_LIMIT_EXCEEDED' });
  } } };
  await processOrderNotifications(env); assert.equal(f.sqlite.prepare('SELECT attempts FROM shop_order_notifications').get().attempts, 0);
  env.ORDER_SENDING_ENABLED = 'true'; await processOrderNotifications(env);
  let job = f.sqlite.prepare('SELECT * FROM shop_order_notifications').get();
  assert.equal(job.status, 'pending'); assert.equal(job.attempts, 1); assert.ok(job.next_attempt_at > Date.now());
  f.sqlite.exec('UPDATE shop_order_notifications SET next_attempt_at = 0');
  env.EMAIL.send = async () => { throw new Error('connection lost after possible acceptance'); };
  await processOrderNotifications(env); job = f.sqlite.prepare('SELECT * FROM shop_order_notifications').get();
  assert.equal(job.status, 'uncertain'); assert.equal(job.attempts, 2);
  await processOrderNotifications(env); assert.equal(f.sqlite.prepare('SELECT attempts FROM shop_order_notifications').get().attempts, 2);
  assert.equal((await f.previewAdmin('orders/1/retry-email', 'POST', {})).status, 400);
  assert.equal((await f.previewAdmin('orders/1/retry-email', 'POST', { confirm: 'RETRY' })).status, 200);
});

test('Czech QR payments retain exact cents and symbols and render with the self-hosted encoder', () => {
  assert.equal(validIban(iban), true); assert.equal(validIban('CZ0055000000001265098001'), false);
  const payment = paymentDetails({ id: 1, price_cents: 149001, shipping_cents: 7900, iban, recipient: 'DigiShot',
    message_template: 'Díky * {order} {vs}', variable_symbol: '260000001', constant_symbol: '0308', specific_symbol: '1',
    due_date: '2026-12-01', environment: 'production', status: 'awaiting_payment', variant: 'blush' }, { BANK_TRANSFER_ENABLED: 'true' });
  assert.match(payment.spayd, /AM:1569\.01/); assert.match(payment.spayd, /MSG:DIKY%20%2A%20DS-0000001%20260000001/);
  assert.match(payment.spayd, /X-KS:0308/); assert.equal(payment.test, false);
  const qr = QrCode.encodeText(payment.spayd, QrCode.Ecc.MEDIUM);
  assert.ok(qr.size >= 21); assert.equal(qr.getModule(0, 0), true); assert.equal(qr.getModule(1, 1), false);
  assert.equal(validateSettings({ version: 1, enabled: 1, iban: '', recipient: '', price_cents: 149000, shipping_cents: 0,
    due_days: 7, message_template: 'DIGISHOT {vs}', vs_prefix: '', constant_symbol: '', specific_symbol: '' }), null);
});

test('all purchase entry points lead directly to the order form', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const links = html.match(/<a\b[^>]*\bdata-order-link\b[^>]*>/g) ?? [];
  assert.ok(links.length >= 4);
  for (const link of links) assert.match(link, /\shref="\/order"/);
  const checkout = readFileSync(new URL('../public/order/index.html', import.meta.url), 'utf8');
  for (const name of ['name', 'email', 'phone', 'street', 'city', 'postal_code', 'country', 'accept_terms']) assert.ok(checkout.includes(`name="${name}"`));
  assert.doesNotMatch(checkout, /add.to.cart|Shopify/i);
});

function signedLegacyPayment(f, body) {
  const hash = value => createHash('sha256').update(value).digest('hex');
  const { name, email, phone, street, city, postal_code, note, variant, language = 'cz' } = body;
  const symbol = '2612345678';
  const payment = { id: 0, variant, status: 'awaiting_payment', price_cents: 149000, shipping_cents: 7900,
    iban, recipient: 'DigiShot', variable_symbol: symbol, constant_symbol: '', specific_symbol: '',
    due_date: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10), environment: f.env.ENVIRONMENT,
    message_template: `Díky VS ${symbol} / ${symbol}` };
  const encoded = Buffer.from(JSON.stringify({
    scope: 'digishot-payment-v1', environment: f.env.ENVIRONMENT, request_id: body.request_id,
    receipt_hash: hash(body.receipt_token), customer_hash: hash(JSON.stringify({ name, email, phone, street, city, postal_code, note, variant, language })),
    payment,
  })).toString('base64');
  return { order: paymentDetails(payment, f.env), payment_draft: `${encoded}.${createHmac('sha256', f.env.TURNSTILE_SECRET).update(encoded).digest('hex')}` };
}

test('an already-issued payment draft keeps its reference and becomes a claimed order when submitted', async t => {
  const f = setup(t), body = f.body();
  const preview = signedLegacyPayment(f, body);
  const payload = { ...body, payment_draft: preview.payment_draft, payment_confirmed: true,
    status: 'paid', price_cents: 1, 'cf-turnstile-response': 'expired-token' };
  // A verified draft retains its original terms even when the shop is paused or repriced.
  f.sqlite.exec('UPDATE shop_settings SET price_cents = 200000, shipping_cents = 20000, enabled = 0, version = version + 1');
  f.sqlite.exec("UPDATE shop_stock SET quantity = 0 WHERE variant = 'black'");
  const saved = await f.post(payload);
  assert.equal(saved.status, 201);
  const { order } = await saved.json();
  assert.equal(order.status, 'claimed_payment');
  for (const key of ['spayd', 'message', 'variable_symbol', 'iban', 'due_date', 'total_cents', 'variant']) {
    assert.equal(order[key], preview.order[key], key);
  }
  assert.equal(f.verifications(), 0, 'the signed preview replaces the spent single-use Turnstile token');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_order_notifications').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_customer_notifications').get().n, 1);
  const retry = await f.post(payload);
  assert.equal(retry.status, 200);
  assert.deepEqual((await retry.json()).order, order);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 1);
  assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, -1);
  const confirmed = await f.admin('orders/1/status', 'POST', { previous: 'claimed_payment', status: 'paid' });
  assert.equal(confirmed.status, 200);
  assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders').get().status, 'paid');
});

test('payment drafts reject missing confirmation, tampering, changed customers and use in another environment', async t => {
  const f = setup(t), body = f.body();
  const preview = signedLegacyPayment(f, body);
  const payload = { ...body, payment_draft: preview.payment_draft, payment_confirmed: true };
  assert.equal((await f.post({ ...payload, payment_confirmed: false })).status, 400);
  assert.equal((await f.post({ ...payload, email: 'someone@example.com' })).status, 409);
  assert.equal((await f.post({ ...payload, variant: 'white' })).status, 409);
  assert.equal((await f.post({ ...payload, receipt_token: 'b'.repeat(64) })).status, 409);
  assert.equal((await f.post({ ...payload, request_id: crypto.randomUUID() })).status, 409);
  const [encoded, signature] = preview.payment_draft.split('.');
  const modified = JSON.parse(Buffer.from(encoded, 'base64').toString());
  modified.payment.price_cents = 1;
  assert.equal((await f.post({ ...payload,
    payment_draft: `${Buffer.from(JSON.stringify(modified)).toString('base64')}.${signature}` })).status, 409);
  assert.equal(await verifyPaymentDraft(preview.payment_draft, { ...f.env, ENVIRONMENT: 'preview' },
    body.request_id, modified.receipt_hash, modified.customer_hash), null);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 0);
  t.mock.method(Date, 'now', () => Date.parse(`${preview.order.due_date}T00:00:00Z`) + 86400000);
  assert.equal((await f.post(payload)).status, 409);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 0);
});

test('reporting payment requires receipt credentials and updates the existing order once', async t => {
  const f = setup(t), body = f.body();
  const { order } = await (await f.post(body)).json();
  const claim = (headers = {}) => handleRequest(new Request(`${local}/api/orders/${body.request_id}/claim-payment`, {
    method: 'POST', headers: { Origin: local, Authorization: `Bearer ${token}`, ...headers },
  }), f.env);
  assert.equal((await claim({ Authorization: `Bearer ${'b'.repeat(64)}` })).status, 404);
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  assert.equal((await claim()).status, 404);
  f.sqlite.exec("UPDATE shop_orders SET environment = 'local'");
  assert.equal((await claim({ Origin: 'https://evil.example' })).status, 403);
  assert.equal(f.sqlite.prepare('SELECT status FROM shop_orders').get().status, 'awaiting_payment');
  for (const response of await Promise.all([claim(), claim()])) {
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).order, { ...order, status: 'claimed_payment' });
  }
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_orders').get().n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_order_notifications').get().n, 1);
  assert.deepEqual(f.sqlite.prepare('SELECT step, status FROM shop_customer_notifications ORDER BY id').all().map(row => [row.step, row.status]), [
    ['awaiting_payment', 'skipped'], ['claimed_payment', 'pending'],
  ]);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'claimed_payment', status: 'paid' })).status, 200);
  assert.equal((await (await claim()).json()).order.status, 'paid');
});

test('submitting an old payment draft rolls back the order and notifications if its reference conflicts', async t => {
  const f = setup(t), body = f.body();
  const preview = signedLegacyPayment(f, body);
  await f.post(f.body());
  f.sqlite.prepare('UPDATE shop_orders SET variable_symbol = ?').run(preview.order.variable_symbol);
  const response = await f.post({ ...body, payment_draft: preview.payment_draft, payment_confirmed: true });
  assert.equal(response.status, 503);
  for (const table of ['shop_orders', 'shop_order_notifications', 'shop_customer_notifications']) {
    assert.equal(f.sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, 1);
  }
});

test('Packeta COD bypasses Stripe, exports the full total and invoices only after pickup', async t => {
  const f = setup(t);
  delete f.env.BANK_TRANSFER_ENABLED;
  const point = { payment_method: 'cod', packeta_point_id: '79', packeta_point_name: 'Z-BOX Praha' };
  assert.equal((await f.post(f.body(point))).status, 400);
  Object.assign(f.env, { PACKETA_API_KEY: '702e54adc2bbdef5', STRIPE_CHECKOUT_ENABLED: 'true',
    STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture', VITE_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture' });
  assert.equal((await f.post(f.body({ payment_method: 'cod' }))).status, 400);
  f.sqlite.exec('UPDATE shop_settings SET shipping_cents = 7901');
  assert.equal((await f.post(f.body(point))).status, 400);
  f.sqlite.exec('UPDATE shop_settings SET shipping_cents = 7900');
  const { order } = await (await f.post(f.body(point))).json();
  assert.equal(order.payment_method, 'cod');
  assert.equal(order.total_cents, 156900);
  assert.equal('iban' in order || 'spayd' in order || 'expires_at' in order, false);
  const view = receiptView(order, 'en');
  assert.equal(view.payable, false);
  assert.match(view.status, /Pay Packeta/);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' })).status, 409);
  const today = f.sqlite.prepare('SELECT today FROM shop_business_date').get().today;
  const invoice = { confirm: 'ISSUE_INVOICE', sale_date: today };
  assert.equal((await f.admin('orders/1/invoice', 'POST', { ...invoice, delivery_date: today })).status, 409);
  const csv = await f.admin('shipping/export', 'POST', { ids: [1] });
  assert.match(await csv.text(), /;"1569";"CZK";"1569";/);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'cancelled' })).status, 409);
  assert.equal((await f.admin('orders/1/invoice', 'POST', invoice)).status, 409);
  assert.equal((await f.admin('orders/1/invoice', 'POST', { ...invoice, delivery_date: today })).status, 200);
  assert.equal((await f.admin('orders/1/credit-note', 'POST', { confirm: 'CREDIT_NOTE' })).status, 200);
  assert.equal((await f.post(f.body({ ...point, country: 'SK', phone: '+421901123456' }))).status, 201);
  const slovak = f.sqlite.prepare('SELECT * FROM shop_orders WHERE id = 2').get();
  const confirmation = await customerOrderMessage(f.env, slovak, 'awaiting_payment');
  assert.match(confirmation.subject, /dobírka/);
  assert.match(confirmation.text, /přepočte celkovou částku na eura/);
  assert.doesNotMatch(confirmation.text, /IBAN|převodem|Stripe/);
  assert.match(confirmation.text, /3–5 pracovních dnů od obdržení objednávky/);
  const english = await customerOrderMessage(f.env, { ...slovak, language: 'en' }, 'awaiting_payment');
  assert.match(english.text, /Pay Packeta at pickup/);
  assert.match(english.text, /converts the total to euros/);
  assert.equal((await f.admin('orders/2/status', 'POST', { previous: 'awaiting_payment', status: 'cancelled' })).status, 200);
  assert.equal(f.sqlite.prepare("SELECT quantity FROM shop_stock WHERE variant = 'black'").get().quantity, 99);
});

test('Packeta widget config requires a valid pickup point, stores it privately, and includes it in admin and emails', async t => {
  const f = setup(t);
  f.env.PACKETA_API_KEY = '702e54adc2bbdef5';
  const cfg = await (await handleRequest(new Request(`${local}/api/shop/config`), f.env)).json();
  assert.equal(cfg.packeta_api_key, '702e54adc2bbdef5');

  // When Packeta is configured, manual orders without a pickup point or malformed IDs are rejected.
  assert.equal((await f.post(f.body())).status, 400);
  assert.equal((await f.post(f.body({ packeta_point_id: 'abc', packeta_point_name: 'Z-BOX Praha' }))).status, 400);
  assert.equal((await f.post(f.body({ packeta_point_id: '12345', packeta_point_name: '' }))).status, 400);

  // Streets without house numbers are accepted when backed by a selected Packeta pickup point.
  const payload = f.body({
    street: 'Náměstí Míru', city: 'Praha 2', postal_code: '120 00',
    packeta_point_id: '12345', packeta_point_name: 'Z-BOX Praha 2, Náměstí Míru',
  });
  const created = await f.post(payload);
  assert.equal(created.status, 201);
  const { order } = await created.json();
  assert.equal('packeta_point_id' in order, false);
  assert.equal('packeta_point_name' in order, false);
  assert.doesNotMatch(JSON.stringify(order), /12345|Náměstí Míru/);

  const stored = f.sqlite.prepare('SELECT packeta_point_id, packeta_point_name, street, postal_code FROM shop_orders WHERE id = 1').get();
  assert.deepEqual({ ...stored }, {
    packeta_point_id: '12345', packeta_point_name: 'Z-BOX Praha 2, Náměstí Míru', street: 'Náměstí Míru', postal_code: '12000',
  });

  const adminList = await (await f.admin('orders')).json();
  assert.equal(adminList.orders[0].packeta_point_id, '12345');
  assert.equal(adminList.orders[0].packeta_point_name, 'Z-BOX Praha 2, Náměstí Míru');

  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const emails = [];
  await processOrderNotifications({ ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(msg) {
    emails.push(msg); return { messageId: `packeta-${emails.length}` };
  } } });
  const owner = emails.find(e => e.to === 'jan.michalek@trydigishot.com');
  const buyer = emails.find(e => e.to === 'jan@example.com');
  assert.match(owner.text, /Packeta: Z-BOX Praha 2, Náměstí Míru \(ID 12345\)/);
  assert.match(buyer.text, /Výdejní místo \(Zásilkovna\):[\s\S]*Z-BOX Praha 2, Náměstí Míru \(ID 12345\)/);
});

test('Shipping exports only selected pickup orders as Packeta v8 and requires confirmation for risks', async t => {
  assert.deepEqual(splitCustomerName('Jan Karel Novák'), { name: 'Jan Karel', surname: 'Novák' });
  assert.deepEqual(splitCustomerName('Madonna'), { name: 'Madonna', surname: 'Madonna' });
  const f = setup(t);
  f.env.PACKETA_ESHOP = 'DigiShot';
  const point = { packeta_point_id: '79', packeta_point_name: 'Z-BOX Praha 2' };
  for (const fields of [point, { ...point, name: 'Eliška "Eli" Černá', phone: '0905 123 456', country: 'SK',
    packeta_point_id: '999', packeta_point_name: 'Z-BOX Bratislava', city: 'Bratislava', postal_code: '811 01' }, {}, point]) {
    assert.equal((await f.post(f.body(fields))).status, 201);
  }
  f.sqlite.exec("UPDATE shop_orders SET status = 'paid' WHERE id IN (1, 3, 4)");
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview' WHERE id = 4");
  const download = (ids, confirm) => f.admin('shipping/export', 'POST', { ids, confirm });
  assert.equal((await f.admin('shipping', 'GET', undefined, { Cookie: '' })).status, 401);
  assert.equal((await f.admin('shipping/export', 'POST', { ids: [1] }, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await download([])).status, 400);
  assert.equal((await download([1, 1])).status, 400);
  assert.equal((await download([1, 4], 'EXPORT_RISKY')).status, 409);
  assert.equal((await download([1, 3], 'EXPORT_RISKY')).status, 409);
  assert.equal((await download([1, 2])).status, 409);
  assert.equal((await (await f.admin('shipping?exported=1')).json()).orders.length, 0);
  const csv = await download([2, 1], 'EXPORT_RISKY');
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get('Content-Type'), 'text/csv; charset=utf-8');
  assert.match(csv.headers.get('Content-Disposition'), /attachment;.*\.csv/);
  assert.equal(csv.headers.get('Cache-Control'), 'no-store');
  const [version, header, first, second, end] = (await csv.text()).split('\r\n');
  assert.equal(version, 'version 8');
  assert.equal(header.split(';').length, 30);
  assert.equal(first.split(';').length, 30);
  assert.equal(first.split(';').slice(0, 14).join(';'),
    ';"DS-0000001";"Jan";"Novák";;"jan@example.com";"+420777123456";"0";"CZK";"1569";"0.3";"79";"DigiShot";"0"');
  assert.match(second, /^;"DS-0000002";"Eliška ""Eli""";"Černá";;"jan@example.com";"\+421905123456";"0";"CZK";"1569";"0.3";"999"/);
  assert.equal(end, '');
  const list = (await (await f.admin('shipping?status=paid&exported=1&tracked=0')).json()).orders;
  assert.deepEqual(list.map(order => order.id), [1]);
  assert.ok(list[0].packeta_exported_at);
  assert.equal(list[0].packeta_barcode, null);
  assert.equal((await download([1])).status, 409);
  assert.equal((await download([1], 'EXPORT_RISKY')).status, 200);
  assert.equal((await f.admin('orders/1/packeta', 'POST', {})).status, 404);
  assert.equal((await f.admin('orders/1/packeta-label')).status, 404);
  assert.equal(f.verifications(), 4);
});

test('manual delivery note sync only reads Packeta, skips ambiguous matches and leaves emails alone', async t => {
  const f = setup(t);
  for (let i = 0; i < 4; i++) await f.post(f.body({ packeta_point_id: '79', packeta_point_name: 'Praha' }));
  f.sqlite.exec("UPDATE shop_orders SET status = 'paid'");
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview' WHERE id = 3");
  f.sqlite.exec("UPDATE shop_orders SET packeta_packet_id = '4665757099', packeta_barcode = 'Z4665757099' WHERE id = 4");
  const sync = (shipment = 'D-ABC-XM-12345678') => f.admin('shipping/sync', 'POST', { shipment });
  assert.equal((await sync()).status, 503);
  f.env.PACKETA_API_PASSWORD = 'a&b' + 'x'.repeat(20);
  assert.equal((await sync('D-<tag>')).status, 400);
  assert.equal((await f.previewAdmin('shipping/sync', 'POST', { shipment: 'B-12345678' })).status, 503);
  const packets = ['DS-0000001', 'DS-0000002', 'DS-0000002', 'DS-0000003', 'DS-0000004', 'other'];
  const calls = [];
  let fault = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://www.zasilkovna.cz/api/rest');
    const xml = options.body;
    calls.push(xml);
    assert.match(xml, /<apiPassword>a&amp;b/);
    assert.doesNotMatch(xml, /jan@example|DS-000/);
    if (xml.startsWith('<shipmentPackets>')) {
      const rows = packets.map((_, i) => `<packet><id>466575701${i}</id><barcode>Z466575701${i}</barcode></packet>`);
      return new Response(`<response><status>ok</status><result><packets>${rows.join('')}</packets></result></response>`);
    }
    assert.match(xml, /^<packetInfo>/);
    const index = Number(xml.match(/<packetId>466575701(\d)<\/packetId>/)[1]);
    if (fault && index === 5) return new Response('<response><status>fault</status></response>');
    return new Response(`<response><status>ok</status><result><number>${packets[index]}</number></result></response>`);
  });
  assert.equal((await sync()).status, 502);
  assert.equal(f.sqlite.prepare('SELECT packeta_barcode FROM shop_orders WHERE id = 1').get().packeta_barcode, null);
  fault = false;
  assert.deepEqual(await (await sync('B-12345678')).json(), { imported: 1, skipped: 5 });
  assert.match(calls[0], /<shipmentId>D-ABC-XM-12345678<\/shipmentId>/);
  assert.deepEqual(await (await sync()).json(), { imported: 0, skipped: 6 });
  const orders = (await (await f.admin('shipping?tracked=1&status=paid')).json()).orders;
  assert.deepEqual(orders.map(o => o.packeta_barcode), ['Z4665757099', 'Z4665757010']);
  assert.equal(f.sqlite.prepare('SELECT packeta_barcode FROM shop_orders WHERE id = 3').get().packeta_barcode, null);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM shop_customer_notifications WHERE step = 'shipped'").get().n, 0);
});

test('export is final and never queues a customer notification', async t => {
  const f = setup(t);
  await f.post(f.body({ packeta_point_id: '79', packeta_point_name: 'Praha' }));
  f.sqlite.exec("UPDATE shop_orders SET status = 'paid'");
  const before = f.sqlite.prepare('SELECT id, step, status FROM shop_customer_notifications ORDER BY id').all();
  assert.equal((await f.admin('shipping/export', 'POST', { ids: [1] })).status, 200);
  assert.equal((await f.admin('shipping/ship', 'POST', { ids: [1], confirm: 'SHIP' })).status, 404);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'paid', status: 'shipped' })).status, 400);
  assert.deepEqual(f.sqlite.prepare('SELECT id, step, status FROM shop_customer_notifications ORDER BY id').all(), before);
  const { orders } = await (await f.admin('orders?status=exported')).json();
  assert.equal(orders[0].status, 'paid');
  assert.ok(orders[0].packeta_exported_at);
});

test('admins can issue a missing invoice once without replaying payment or shipping emails', async t => {
  const f = setup(t);
  for (const language of ['cz', 'en']) assert.equal((await f.post(f.body({ language }))).status, 201);
  const today = f.sqlite.prepare('SELECT today FROM shop_business_date').get().today;
  const issue = id => f.admin(`orders/${id}/invoice`, 'POST', { confirm: 'ISSUE_INVOICE', sale_date: today,
    delivery_date: id === 2 ? today : null });
  assert.equal((await issue(1)).status, 409);

  // Simulate payments recorded before invoice numbering was introduced.
  const trigger = f.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'trg_shop_order_invoice'").get().sql;
  f.sqlite.exec(`DROP TRIGGER trg_shop_order_invoice;
    UPDATE shop_orders SET status = 'paid';
    UPDATE shop_orders SET packeta_exported_at = CURRENT_TIMESTAMP WHERE id = 2;
    ${trigger};`);
  assert.equal((await issue(1)).status, 409, 'an active payment email would also send the PDF');
  f.sqlite.exec(`UPDATE shop_customer_notifications SET status = 'sent', provider_message_id = 'original'
    WHERE step = 'paid';
    UPDATE shop_orders SET stripe_refunded_cents = 100 WHERE id = 2;`);
  assert.equal((await issue(2)).status, 409);
  f.sqlite.exec('UPDATE shop_orders SET stripe_refunded_cents = 0 WHERE id = 2');
  assert.equal((await f.admin('orders/1/invoice', 'POST', {})).status, 400);
  assert.equal((await f.previewAdmin('orders/1/invoice', 'POST', { confirm: 'ISSUE_INVOICE', sale_date: today })).status, 409);
  const orders = async () => (await (await f.admin('orders')).json()).orders;
  assert.deepEqual((await orders()).map(o => o.can_issue_invoice), [1, 1]);
  const attempts = await Promise.all([issue(1), issue(1)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  const second = await (await issue(2)).json();
  assert.equal(second.invoice_number, `${today.slice(0, 4)}00002`);
  assert.equal(second.invoice_issued_at, today);
  assert.deepEqual((await orders()).map(o => [o.sale_date, o.delivery_date]), [[today, today], [today, null]]);
  assert.deepEqual((await orders()).map(o => [o.status, o.can_issue_invoice]), [['paid', 0], ['paid', 0]]);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM shop_customer_notifications WHERE step = 'paid' AND provider_message_id = 'original'").get().n, 2);

  f.sqlite.exec(`UPDATE shop_orders SET environment = 'preview';
    UPDATE shop_customer_notifications SET status = 'failed' WHERE step = 'invoice' AND order_id = 1;`);
  assert.equal((await f.previewAdmin('orders/1/retry-email', 'POST', { step: 'invoice', confirm: 'RETRY' })).status, 200);
  const buyer = [];
  const env = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(message) {
    if (message.to === 'jan@example.com') buyer.push(message);
    return { messageId: 'accepted' };
  } } };
  await Promise.all([processOrderNotifications(env), processOrderNotifications(env)]);
  assert.equal(buyer.length, 2);
  assert.ok(buyer.some(m => m.subject.includes('Faktura') && m.text.includes('Nic dalšího')));
  assert.ok(buyer.some(m => m.subject.includes('Invoice') && m.text.includes('No further payment')));
  for (const message of buyer) {
    assert.equal(message.attachments.length, 1);
    assert.match(message.attachments[0].filename, /^(faktura|invoice)-\d{9}\.pdf$/);
  }
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM shop_invoice_files WHERE kind = 'invoice'").get().n, 2);
});

test('proof of purchase requires verified dates and preserves the archived invoice', async t => {
  const f = setup(t);
  await f.post(f.body());
  f.sqlite.exec("UPDATE shop_orders SET created_at = '2024-02-01 23:10:00'");
  await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' });
  const invoice = async () => new Uint8Array(await (await f.admin('orders/1/invoice')).arrayBuffer());
  const original = await invoice();
  const proof = (sale_date, delivery_date) => f.admin('orders/1/proof', 'POST', { confirm: 'ISSUE_PROOF', sale_date, delivery_date });
  assert.equal((await proof('2024-02-02', '2024-02-04')).status, 409);
  f.sqlite.exec("UPDATE shop_orders SET packeta_exported_at = CURRENT_TIMESTAMP WHERE id = 1");
  assert.equal((await f.admin('orders/1/invoice?type=proof')).status, 404);
  for (const dates of [['2024-02-02', null], ['2024-02-02', '2024-02-30'], ['2024-02-02', '2099-01-01'],
    ['2024-02-05', '2024-02-04'], [null, '2024-02-04']]) {
    assert.equal((await proof(...dates)).status, 400);
  }
  assert.equal((await proof('2024-02-01', '2024-02-04')).status, 409, 'the order was placed after midnight in Prague');
  assert.equal((await proof('2024-02-02', '2024-02-04')).status, 200);
  assert.equal((await proof('2024-02-02', '2024-02-05')).status, 409);
  assert.throws(() => f.sqlite.exec("UPDATE shop_orders SET delivery_date = '2024-02-05'"), /IMMUTABLE/);
  const download = await f.admin('orders/1/invoice?type=proof');
  assert.match(download.headers.get('Content-Disposition'), /doklad-o-koupi-/);
  const pdf = new Uint8Array(await download.arrayBuffer());
  assert.notDeepEqual(pdf, original);
  assert.deepEqual(await invoice(), original);
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const sent = [];
  await processOrderNotifications({ ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(message) {
    if (message.subject.includes('Doklad o zakoupení')) sent.push(message);
    return { messageId: 'accepted' };
  } } });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].attachments[0].content, pdf);
  assert.equal(f.sqlite.prepare("SELECT last_number FROM shop_invoice_sequences WHERE kind = 'invoice'").get().last_number, 1);
});

test('a bank credit blocks fulfillment and uses the leased customer email queue', async t => {
  const f = setup(t);
  f.env.PACKETA_API_KEY = '702e54adc2bbdef5';
  f.env.PACKETA_API_PASSWORD = 'a'.repeat(32);
  assert.equal((await f.post(f.body({ packeta_point_id: '12345', packeta_point_name: 'Z-BOX Praha' }))).status, 201);
  await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' });
  assert.equal((await f.admin('orders/1/credit-note', 'POST', { confirm: 'CREDIT_NOTE' })).status, 200);
  assert.equal((await f.admin('shipping/export', 'POST', { ids: [1] })).status, 409);
  assert.equal((await f.admin('shipping/export', 'POST', { ids: [1] })).status, 409);

  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const credits = [];
  const env = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(message) {
    if (message.subject.includes('Dobropis')) {
      credits.push(message.attachments[0].content);
      if (credits.length === 1) throw Object.assign(new Error(), { code: 'E_RATE_LIMIT_EXCEEDED' });
    }
    return { messageId: 'accepted' };
  } } };
  await processOrderNotifications(env);
  await processOrderNotifications(env);
  assert.equal(credits.length, 1);
  const job = f.sqlite.prepare("SELECT * FROM shop_customer_notifications WHERE step = 'credit_note'");
  assert.equal(job.get().status, 'pending');
  assert.ok(job.get().next_attempt_at > Date.now());
  f.sqlite.exec("UPDATE shop_customer_notifications SET status = 'sending', claimed_at = 0 WHERE step = 'credit_note'");
  await processOrderNotifications(env);
  assert.equal(job.get().status, 'uncertain');
  assert.equal((await f.previewAdmin('orders/1/retry-email', 'POST', { step: 'credit_note', confirm: 'RETRY' })).status, 200);
  await Promise.all([processOrderNotifications(env), processOrderNotifications(env)]);
  assert.equal(job.get().status, 'sent');
  assert.equal(credits.length, 2);
  assert.deepEqual(credits[0], credits[1]);
});

test('missing terms defer the confirmation and retry with the accepted version', async t => {
  const f = setup(t);
  await f.post(f.body());
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const messages = [];
  const env = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true',
    ASSETS: { fetch: async () => new Response('missing', { status: 404 }) },
    EMAIL: { async send(message) { messages.push(message); return { messageId: 'ok' }; } } };
  await processOrderNotifications(env);
  assert.equal(messages.length, 1);
  assert.equal(f.sqlite.prepare('SELECT error_code FROM shop_customer_notifications').get().error_code, 'DOCUMENT_PREPARATION_FAILED');
  f.sqlite.exec('UPDATE shop_customer_notifications SET next_attempt_at = 0');
  await processOrderNotifications({ ...env, ASSETS: f.env.ASSETS });
  assert.equal(messages[1].attachments[0].filename, 'obchodni-podminky-2027-01-01.pdf');
});

test('invoicing assigns gap-free sequential numbers, attaches Czech/EN PDFs, handles credit notes, and exports CSV', async t => {
  const f = setup(t);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date());
  const year = today.slice(0, 4);

  // Order 1 (CZ), Order 2 (cancelled - must not advance sequence), Order 3 (EN).
  assert.equal((await f.post(f.body({ name: 'Příliš Žluťoučký', language: 'cz', email: 'cz@example.com' }))).status, 201);
  assert.equal((await f.post(f.body({ name: '=EVIL()', language: 'cz', email: 'cancel@example.com' }))).status, 201);
  assert.equal((await f.post(f.body({ name: '=SUM(A1)', language: 'en', email: 'en@example.com' }))).status, 201);

  f.sqlite.exec("UPDATE shop_orders SET payment_method = 'stripe' WHERE id = 3");
  // Unpaid orders have no invoice and cannot download PDFs.
  assert.equal((await f.admin('orders/1/invoice', 'GET')).status, 404);
  assert.equal((await f.admin('orders/2/status', 'POST', { previous: 'awaiting_payment', status: 'cancelled' })).status, 200);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' })).status, 200);
  f.sqlite.exec("UPDATE shop_orders SET status = 'paid' WHERE id = 3");

  const rows = f.sqlite.prepare('SELECT id, invoice_number, invoice_issued_at FROM shop_orders ORDER BY id').all();
  assert.equal(rows[0].invoice_number, `${year}00001`);
  assert.equal(rows[0].invoice_issued_at, today);
  assert.equal(rows[1].invoice_number, null);
  assert.equal(rows[2].invoice_number, `${year}00002`);

  // Export never re-issues or alters invoice_number.
  f.sqlite.exec("UPDATE shop_orders SET packeta_exported_at = CURRENT_TIMESTAMP WHERE id = 1");
  assert.equal(f.sqlite.prepare('SELECT invoice_number FROM shop_orders WHERE id = 1').get().invoice_number, `${year}00001`);

  // Admin PDF download returns valid PDF 1.4 with embedded CID fonts & ToUnicode CMap.
  const invPdfResp = await f.admin('orders/1/invoice', 'GET');
  assert.equal(invPdfResp.status, 200);
  assert.equal(invPdfResp.headers.get('Content-Type'), 'application/pdf');
  assert.equal(invPdfResp.headers.get('Cache-Control'), 'no-store');
  assert.match(invPdfResp.headers.get('Content-Disposition'), new RegExp(`faktura-${year}00001\\.pdf`));
  const invPdfText = Buffer.from(await invPdfResp.arrayBuffer()).toString('latin1');
  assert.ok(invPdfText.startsWith('%PDF-1.4'));
  assert.match(invPdfText, /\/Subtype \/Type0/);
  assert.match(invPdfText, /\/ToUnicode /);
  assert.match(invPdfText, /%%EOF/);

  const enPdfResp = await f.admin('orders/3/invoice', 'GET');
  assert.equal(enPdfResp.status, 200);
  assert.match(enPdfResp.headers.get('Content-Disposition'), new RegExp(`invoice-${year}00002\\.pdf`));

  // Paid customer email attaches the invoice PDF and MIME wraps in multipart/mixed.
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const sent = [];
  const previewEnv = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: {
    async send(msg) { sent.push(msg); return { messageId: `inv-${sent.length}` }; },
  } };
  await processOrderNotifications(previewEnv);
  const enPaid = sent.find(m => m.to === 'en@example.com');
  assert.ok(enPaid, 'paid email sent for order 3');
  assert.match(enPaid.text, new RegExp(`Invoice No\\. ${year}00002 is attached`));
  assert.equal(enPaid.attachments?.length, 2);
  assert.deepEqual(Buffer.from(enPaid.attachments[1].content), readFileSync(new URL('../public/terms/2027-01-01-en.pdf', import.meta.url)));
  assert.deepEqual(Buffer.from(enPaid.attachments[0].content), Buffer.from(await enPdfResp.arrayBuffer()));
  assert.equal(enPaid.attachments[0].filename, `invoice-${year}00002.pdf`);
  assert.equal(enPaid.attachments[0].contentType, 'application/pdf');
  const rawMime = buildOrderMime(enPaid);
  assert.match(rawMime, /filename="terms-and-conditions-2027-01-01.pdf"/);
  assert.match(rawMime, /Content-Type: multipart\/mixed;/);
  assert.match(rawMime, new RegExp(`Content-Disposition: attachment; filename="invoice-${year}00002\\.pdf"`));
  assert.match(rawMime, /Content-Type: application\/pdf; name=/);

  // Manual credit note for bank-transfer order requires confirmation, is atomic/idempotent, and queues PDF email.
  f.sqlite.exec("UPDATE shop_orders SET environment = 'local'");
  assert.equal((await f.admin('orders/1/credit-note', 'POST', {})).status, 400);
  const [cn1, cn2] = await Promise.all([
    f.admin('orders/1/credit-note', 'POST', { confirm: 'CREDIT_NOTE' }),
    f.admin('orders/1/credit-note', 'POST', { confirm: 'CREDIT_NOTE' }),
  ]);
  assert.deepEqual([cn1.status, cn2.status].sort(), [200, 409]);
  const cnRow = f.sqlite.prepare(`SELECT credit_note_number, n.status AS credit_note_email_status FROM shop_orders o
    JOIN shop_customer_notifications n ON n.order_id = o.id WHERE o.id = 1 AND step = 'credit_note'`).get();
  assert.equal(cnRow.credit_note_number, `D${year}00001`);
  assert.equal(cnRow.credit_note_email_status, 'pending');

  // Credit note PDF download works and Stripe refund trigger also assigns next sequential credit note.
  const cnPdfResp = await f.admin('orders/1/invoice?type=credit_note', 'GET');
  assert.equal(cnPdfResp.status, 200);
  assert.match(cnPdfResp.headers.get('Content-Disposition'), new RegExp(`dobropis-D${year}00001\\.pdf`));

  f.sqlite.prepare("UPDATE shop_orders SET stripe_refund_status = 'succeeded' WHERE id = 3").run();
  assert.equal(f.sqlite.prepare('SELECT credit_note_number FROM shop_orders WHERE id = 3').get().credit_note_number, `D${year}00002`);

  // Sending credit note emails marks them sent and attaches PDF.
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  sent.length = 0;
  await processOrderNotifications(previewEnv);
  const czCnEmail = sent.find(m => m.to === 'cz@example.com' && m.subject.includes('Dobropis'));
  assert.ok(czCnEmail);
  assert.equal(czCnEmail.attachments?.[0].filename, `dobropis-D${year}00001.pdf`);
  assert.equal(f.sqlite.prepare("SELECT status FROM shop_customer_notifications WHERE order_id = 1 AND step = 'credit_note'").get().status, 'sent');

  // Accountant CSV export returns UTF-8 BOM semicolon CSV with negative credit note numbers and formula safety.
  f.sqlite.exec("UPDATE shop_orders SET environment = 'local'");
  assert.throws(() => f.sqlite.exec("UPDATE shop_orders SET name = 'Changed' WHERE id = 3"), /ISSUED_INVOICE_IMMUTABLE/);
  assert.equal((await f.admin('invoices/export?month=bad', 'GET')).status, 400);
  const csvResp = await f.admin(`invoices/export?month=${today.slice(0, 7)}`, 'GET');
  assert.equal(csvResp.status, 200);
  assert.match(csvResp.headers.get('Content-Type'), /text\/csv; charset=utf-8/);
  const csvBytes = new Uint8Array(await csvResp.arrayBuffer());
  assert.deepEqual([...csvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csvBytes);
  assert.ok(csv.startsWith('\uFEFF"Typ dokladu";"Číslo dokladu"'));
  assert.match(csv, new RegExp(`"Faktura";"${year}00001"`));
  assert.match(csv, new RegExp(`"Dobropis";"D${year}00001".*"-1569\\.00"`));
  assert.match(csv, /"'=SUM\(A1\)"/);

  // Direct PDF + CSV helper smoke check for production mode (no watermark).
  const prodOrder = {
    id: 42, variant: 'blush', name: 'Jan Novák', email: 'jan@example.cz', phone: '+420777123456',
    street: 'Václavská 12', city: 'Praha 1', postal_code: '11000', price_cents: 149000, shipping_cents: 7900,
    variable_symbol: '260000042', payment_method: 'stripe', environment: 'production', language: 'cz',
    packeta_point_id: '79', packeta_point_name: 'Z-BOX Praha 1',
    invoice_number: `${year}00042`, invoice_issued_at: today, credit_note_number: null, credit_note_issued_at: null,
  };
  assert.ok(Buffer.from(buildInvoicePdf(prodOrder, 'invoice')).toString('latin1').startsWith('%PDF-1.4'));
  assert.doesNotMatch(buildInvoicesCsv([prodOrder]), /Václavská|11000|Praha 1/);
  assert.match(buildInvoicesCsv([prodOrder], '2099-01'), /^\uFEFF"Typ dokladu"[^\r\n]+\r\n$/);
});
