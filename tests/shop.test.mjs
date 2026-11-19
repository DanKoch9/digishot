import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createDatabase } from './helpers/sqlite-d1.mjs';
import { handleRequest } from '../src/server/request-handler.ts';
import { processOrderNotifications } from '../src/server/lib/order-notifications.ts';
import { validIban, validateSettings, paymentDetails } from '../src/server/lib/shop.ts';
import { QrCode } from '../public/lib/qrcodegen.js';

const iban = 'CZ5855000000001265098001';
const token = 'a'.repeat(64);
const local = 'http://localhost:8787';
function setup(t) {
  const db = createDatabase(); t.after(() => db.close());
  db.sqlite.prepare(`UPDATE shop_settings SET enabled = 1, iban = ?, recipient = 'DigiShot',
    shipping_cents = 7900, vs_prefix = '26' WHERE id = 1`).run(iban);
  const env = { DB: db.DB, ENVIRONMENT: 'local', ALLOWED_ORIGINS: local, TURNSTILE_HOSTNAMES: 'localhost',
    TURNSTILE_SECRET: 'fixture-secret', TURNSTILE_SITEKEY: 'fixture-sitekey', EMAIL_ADMIN_TOKEN: 'fixture-admin-key' };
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
      headers: { Origin: local, Authorization: 'Bearer fixture-admin-key', 'Content-Type': 'application/json', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}) }), env);
  }
  return { ...db, env, body, post, admin, verifications: () => verifications };
}

test('checkout commits a single camera, immutable bank details and one notification; retries use the same order', async t => {
  const f = setup(t), body = f.body({ price_cents: 1, shipping_cents: -1 });
  const first = await f.post(body); assert.equal(first.status, 201);
  const { order } = await first.json();
  assert.equal(order.total_cents, 156900); assert.equal(order.currency, 'CZK');
  assert.equal(order.status, 'awaiting_payment'); assert.equal(order.variant, 'black');
  assert.equal(order.variable_symbol, '260000001'); assert.equal(order.iban, iban);
  assert.match(order.spayd, /^SPD\*1\.0\*ACC:CZ5855000000001265098001\*AM:1569\.00\*CC:CZK\*/);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM shop_order_notifications').get().n, 1);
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

test('receipt requires the secret, exposes payment data without customer PII, and rejects foreign hosts', async t => {
  const f = setup(t), body = f.body(); await f.post(body);
  const url = `${local}/api/orders/${body.request_id}`;
  assert.equal((await handleRequest(new Request(url), f.env)).status, 404);
  assert.equal((await handleRequest(new Request(url, { headers: { Authorization: `Bearer ${'b'.repeat(64)}` } }), f.env)).status, 404);
  const res = await handleRequest(new Request(url, { headers: { Authorization: `Bearer ${token}` } }), f.env);
  const data = await res.json(); assert.equal(res.status, 200);
  for (const field of ['name', 'email', 'phone', 'street', 'receipt_hash']) assert.equal(field in data.order, false);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal((await handleRequest(new Request('https://evil.example/api/shop/config'), { ...f.env, ENVIRONMENT: 'production' })).status, 403);
});

test('invalid shipping, missing consent, stale prices and failed verification never create orders', async t => {
  const f = setup(t);
  for (const invalid of [{ country: 'SK' }, { city: '' }, { postal_code: '123456' }, { variant: 'unknown' },
    { accept_terms: false }, { email: 'bad@' }, { name: '\n' }, { phone: 'abcdefghijk' }, { quantity: 2, country: 'US' }]) {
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
});

test('admin enforces authentication, same-origin writes, valid bank details and optimistic settings updates', async t => {
  const f = setup(t);
  assert.equal((await f.admin('settings', 'GET', null, { Authorization: 'Bearer wrong' })).status, 401);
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
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'shipped' })).status, 400);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' })).status, 200);
  assert.equal((await f.admin('orders/1/status', 'POST', { previous: 'awaiting_payment', status: 'paid' })).status, 409);
  const list = await (await f.admin('orders')).json();
  assert.equal(list.orders[0].status, 'paid'); assert.equal('receipt_hash' in list.orders[0], false);
  assert.equal(list.orders[0].name, 'Jan Novák');
});

test('notifications send to Jan and Daniel, include shipping information, and concurrent processors send once', async t => {
  const f = setup(t); await f.post(f.body({ note: '<script>hello</script>' }));
  f.sqlite.exec("UPDATE shop_orders SET environment = 'preview'");
  const emails = [], env = { ...f.env, ENVIRONMENT: 'preview', ORDER_SENDING_ENABLED: 'true', EMAIL: { async send(message) {
    emails.push(message); return { messageId: 'accepted-1' };
  } } };
  await Promise.all([processOrderNotifications(env), processOrderNotifications(env)]);
  assert.equal(emails.length, 1); assert.equal(emails[0].to, 'jan.michalek@trydigishot.com');
  assert.deepEqual(emails[0].cc, ['daniel.koch@trydigishot.com']);
  assert.match(emails[0].subject, /^\[TEST\] DigiShot order DS-0000001/);
  assert.match(emails[0].text, /Jan Novák[\s\S]*Dlouhá 12[\s\S]*11000 Praha/);
  assert.match(emails[0].text, /1569\.00 CZK/); assert.doesNotMatch(emails[0].html, /<script>/);
  assert.equal(f.sqlite.prepare('SELECT status FROM shop_order_notifications').get().status, 'sent');
  await processOrderNotifications(env); assert.equal(emails.length, 1);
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
  assert.equal((await f.admin('orders/1/retry-email', 'POST', {})).status, 400);
  assert.equal((await f.admin('orders/1/retry-email', 'POST', { confirm: 'RETRY' })).status, 200);
});

test('Czech QR payments retain exact cents and symbols and render with the self-hosted encoder', () => {
  assert.equal(validIban(iban), true); assert.equal(validIban('CZ0055000000001265098001'), false);
  const payment = paymentDetails({ id: 1, price_cents: 149001, shipping_cents: 7900, iban, recipient: 'DigiShot',
    message_template: 'Díky * {order} {vs}', variable_symbol: '260000001', constant_symbol: '0308', specific_symbol: '1',
    due_date: '2026-12-01', environment: 'production', status: 'awaiting_payment', variant: 'blush' });
  assert.match(payment.spayd, /AM:1569\.01/); assert.match(payment.spayd, /MSG:DIKY%20%2A%20DS-0000001%20260000001/);
  assert.match(payment.spayd, /X-KS:0308/); assert.equal(payment.test, false);
  const qr = QrCode.encodeText(payment.spayd, QrCode.Ecc.MEDIUM);
  assert.ok(qr.size >= 21); assert.equal(qr.getModule(0, 0), true); assert.equal(qr.getModule(1, 1), false);
  assert.equal(validateSettings({ version: 1, enabled: 1, iban: '', recipient: '', price_cents: 149000, shipping_cents: 0,
    due_days: 7, message_template: 'DIGISHOT {vs}', vs_prefix: '', constant_symbol: '', specific_symbol: '' }), null);
});

test('all purchase entry points lead to /order without an email-first waitlist or cart', () => {
  // Skip the generated inline critical CSS when inspecting the homepage.
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').split('\n').slice(79).join('\n');
  assert.ok((html.match(/data-order-link/g) || []).length >= 4);
  assert.doesNotMatch(html, /id="(?:waitlist-modal|hero-email-input|footer-email-input|hero-waitlist-form)"/);
  assert.match(html, /href="\/order"/);
  const checkout = readFileSync(new URL('../public/order/index.html', import.meta.url), 'utf8');
  for (const name of ['name', 'email', 'phone', 'street', 'city', 'postal_code', 'country', 'accept_terms']) assert.ok(checkout.includes(`name="${name}"`));
  assert.doesNotMatch(checkout, /add.to.cart|Shopify|Stripe/i);
});
