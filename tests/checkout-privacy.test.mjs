import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { saveReceiptCredentials, restoreReceiptCredentials, forgetReceiptCredentials } from '../public/order/receipt-storage.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const orderSource = read('../public/order/order.js').replace(/^import .+;\n/gm, '')
  .replace(/\ninit\(\);\s*$/, '\nglobalThis.checkoutInitialized = init();');
const analyticsSource = read('../public/analytics.js');
const storageKey = 'digishot.current-order.v2';
const legacyKey = 'digishot.current-order.v1';
const capability = { request_id: 'a1234567-1234-4234-8234-123456789abc', receipt_token: 'a'.repeat(64) };
const contact = { name: 'Private Customer', email: 'private@example.test', phone: '+420777123456', street: 'Private street 123', city: 'Praha', postal_code: '11000', country: 'CZ', note: 'Private delivery note', accept_terms: 'on' };

function storage(entries = []) {
  const values = new Map(entries);
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('receipt storage retains only a validated capability in the current tab and removes persistent legacy credentials', () => {
  const browser = { sessionStorage: storage(), localStorage: storage([[legacyKey, JSON.stringify(capability)]]) };
  saveReceiptCredentials({ ...capability, ...contact }, browser);
  assert.equal(browser.localStorage.values.size, 1);
  assert.deepEqual(JSON.parse(browser.sessionStorage.getItem(storageKey)), capability);
  assert.deepEqual(restoreReceiptCredentials(browser), capability);
  assert.equal(browser.localStorage.getItem(legacyKey), null);
  assert.doesNotMatch(JSON.stringify([...browser.sessionStorage.values]), /Private|private@|777123456/);
  forgetReceiptCredentials(browser);
  assert.equal(browser.sessionStorage.getItem(storageKey), null);
});

test('malformed receipt credentials cannot become an API URL or authorization header', () => {
  for (const value of [null, {}, { ...capability, request_id: '../customer-data' }, { ...capability, receipt_token: 'short' }, { ...capability, receipt_token: 'a'.repeat(64) + '\r\n' }]) {
    const browser = { sessionStorage: storage([[storageKey, JSON.stringify(value)]]), localStorage: storage() };
    assert.equal(restoreReceiptCredentials(browser), null);
    assert.equal(browser.sessionStorage.getItem(storageKey), null);
    saveReceiptCredentials(value, browser);
    assert.equal(browser.sessionStorage.getItem(storageKey), null);
  }
  const blocked = {};
  for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(blocked, name, { get() { throw new Error('Storage unavailable'); } });
  assert.equal(restoreReceiptCredentials(blocked), null);
  assert.doesNotThrow(() => saveReceiptCredentials(capability, blocked));
  assert.doesNotThrow(() => forgetReceiptCredentials(blocked));
});

test('checkout never initializes analytics even if its loader is included accidentally', () => {
  for (const pathname of ['/order', '/order/', '/order/index.html', '/ORDER']) {
    const window = { location: { origin: 'https://trydigishot.com', pathname } };
    vm.runInNewContext(analyticsSource, { window, document: new Proxy({}, { get() { throw new Error('Analytics accessed the checkout document'); } }) });
    assert.equal(window.dataLayer, undefined, pathname);
    assert.equal(window.gtag, undefined, pathname);
  }
  const html = read('../public/order/index.html');
  assert.doesNotMatch(html, /analytics\.js|googletagmanager|google-analytics/);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.match(html, /<form id="order-form" method="post" action="\/api\/orders">/);
});

class Element {
  constructor() { this.events = {}; this.children = []; this.hidden = false; this.dataset = {}; this.style = { setProperty() {} }; this.classList = { remove() {}, toggle() {} }; }
  addEventListener(type, listener) { this.events[type] = listener; }
  querySelectorAll() { return this.children; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
}

async function checkout({ succeed = true, existing } = {}) {
  const elements = new Map();
  const element = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const form = element('order-form');
  form.values = { ...contact };
  form.reset = () => { form.values = {}; };
  const requests = [], events = {};
  const browser = { sessionStorage: storage(existing ? [[storageKey, JSON.stringify(existing)]] : []), localStorage: storage() };
  const document = {
    getElementById: element,
    documentElement: { classList: { remove() {} } },
    querySelectorAll: () => [], createElement: () => new Element(),
    addEventListener() {}, head: { append() {} },
  };
  const window = { addEventListener: (type, listener) => { events[type] = listener; }, scrollTo() {}, turnstile: { render(selector, options) { options.callback('verification-token'); return 1; }, reset() {} } };
  const context = vm.createContext({
    document, window, location: { search: '?variant=blush' }, URLSearchParams, Intl, crypto: webcrypto,
    VARIANTS: { blush: { id: 'blush', name: 'Blush', image: 'pink', colorDot: '#fff' } }, COPY: { cz: {} },
    getPreference: () => null, setPreference() {}, initPreferences() {},
    createShopCountdown: () => ({ render() {}, update() {} }), shopOpeningDelay: () => null, shopOpeningMessage: () => '',
    receiptView: () => ({ payable: false, details: [], status: 'paid', title: 'Paid' }),
    saveReceiptCredentials: value => saveReceiptCredentials(value, browser),
    restoreReceiptCredentials: () => restoreReceiptCredentials(browser), forgetReceiptCredentials: () => forgetReceiptCredentials(browser),
    FormData: class { constructor(form) { return Object.entries(form.values); } },
    clearTimeout, setTimeout,
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/shop/config') return { ok: true, json: async () => ({ enabled: true, sitekey: 'public-test-sitekey', version: 1, price_cents: 100, shipping_cents: 100 }) };
      return { ok: succeed, status: succeed ? 201 : 503, json: async () => succeed ? { order: { number: '123', total_cents: 200 } } : { error: 'Please try again' } };
    },
  });
  vm.runInContext(orderSource, context);
  await context.checkoutInitialized;
  return { form, requests, browser, events, submit: () => form.events.submit({ preventDefault() {}, currentTarget: form }) };
}

test('checkout sends PII only in a same-origin POST body, rejects redirects and clears confirmed contact fields', async () => {
  const app = await checkout();
  await app.submit();
  assert.equal(app.requests.length, 2);
  const request = app.requests[1];
  assert.equal(request.url, '/api/orders');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.options.referrerPolicy, 'no-referrer');
  assert.equal(request.options.cache, 'no-store');
  assert.equal(JSON.parse(request.options.body).email, contact.email);
  assert.deepEqual(app.form.values, {});
  assert.equal(app.browser.localStorage.values.size, 0);
  assert.doesNotMatch(JSON.stringify([...app.browser.sessionStorage.values]), /Private|private@|777123456/);
});

test('failed checkout preserves contact fields for retry and pagehide clears a back/forward snapshot', async () => {
  const app = await checkout({ succeed: false });
  await app.submit();
  assert.deepEqual(app.form.values, contact);
  app.events.pagehide();
  assert.deepEqual(app.form.values, {});
});

test('refresh restores only payment state using an authorization header without putting the capability in the URL', async () => {
  const app = await checkout({ existing: capability });
  assert.equal(app.requests.length, 1);
  const request = app.requests[0];
  assert.equal(request.url, `/api/orders/${capability.request_id}`);
  assert.equal(request.options.headers.Authorization, `Bearer ${capability.receipt_token}`);
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.options.referrerPolicy, 'no-referrer');
  assert.equal(request.options.cache, 'no-store');
  assert.doesNotMatch(request.url, /receipt|token|Private|private@/);
  assert.deepEqual(app.form.values, {});
});
