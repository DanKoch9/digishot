import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { saveReceiptCredentials, restoreReceiptCredentials, forgetReceiptCredentials } from '../public/order/receipt-storage.js';
import { receiptView } from '../public/order/receipt.js';
import { COPY } from '../public/order/copy.js';
import { stockLabel, VARIANTS } from '../public/product.js';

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
  for (const pathname of ['/order', '/order/', '/order/index.html', '/order/confirm', '/ORDER', '/return', '/return/']) {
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

const androidChrome = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const iphoneSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

async function checkout({ succeed = true, existing, paymentOrder, navigator = {}, autoVerify = true, missing = [], credentialError = false,
  confirmFailures = 0, holdConfirmation = false, stock, soldOut = false, stripeKey, qrEnabled = false, Stripe, sessionResponse, lang,
  packetaKey, Packeta, onPacketaScript, retryAfter,
  onStripeScript, onConfig,
  pathname = '/order', search = '?variant=blush' } = {}) {
  navigator.userAgent ??= androidChrome;
  const elements = new Map();
  const element = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const form = element('order-form');
  form.values = { ...contact };
  element('order-country').value = contact.country;
  form.reset = () => { form.values = {}; };
  form.checkValidity = () => true;
  form.requestSubmit = () => { form.submission = form.events.submit({ preventDefault() {}, currentTarget: form }); };
  const requests = [], scripts = [], events = {};
  let releaseConfirmation;
  const timers = new Map(); let timerId = 0, verificationOptions;
  const browser = { sessionStorage: storage(existing ? [[storageKey, JSON.stringify(existing)]] : []), localStorage: storage() };
  const document = {
    getElementById: id => missing.includes(id) ? null : element(id),
    documentElement: { classList: { remove() {}, contains: () => true } },
    querySelectorAll: () => [], createElement: () => new Element(),
    addEventListener() {}, head: { append(script) {
      scripts.push(script);
      if (script.src?.includes('packeta.com')) onPacketaScript?.(script, window);
      else if (onStripeScript) onStripeScript(script, window);
    } },
  };
  const location = { pathname, search, assign(value) { this.href = value; } };
  const window = { Stripe, Packeta, addEventListener: (type, listener) => { events[type] = listener; }, scrollTo() {}, turnstile: {
    render(selector, options) { verificationOptions = options; if (autoVerify) options.callback('verification-token'); return 1; },
    reset() { if (autoVerify) verificationOptions.callback('verification-token'); },
  } };
  const context = vm.createContext({
    document, window, navigator, File, atob, location, URLSearchParams, Intl, AbortController, AbortSignal,
    crypto: credentialError ? { randomUUID() { throw new Error('Credentials unavailable'); } } : webcrypto,
    VARIANTS, COPY, stockLabel,
    getPreference: key => key === 'digishot_lang' ? lang : null, initPreferences() {},
    createShopCountdown: () => ({ render() {}, update() {} }), shopOpeningDelay: () => null, shopOpeningMessage: () => '',
    receiptView: paymentOrder ? receiptView : () => ({ payable: false, details: [], status: 'paid', title: 'Paid' }),
    paymentQr: () => ({ svg: '<svg></svg>', png: 'data:image/png;base64,cGF5bWVudCBRUiBieXRlcw==' }),
    saveReceiptCredentials: value => saveReceiptCredentials(value, browser),
    restoreReceiptCredentials: () => restoreReceiptCredentials(browser), forgetReceiptCredentials: () => forgetReceiptCredentials(browser),
    FormData: class { constructor(form) {
      const entries = Object.entries(form.values);
      for (const [id, method] of [['order-card', 'stripe'], ['order-qr', 'bank_transfer'], ['order-cod', 'cod']]) {
        const input = element(id);
        if (input.checked && !input.disabled) entries.push(['payment_method', method]);
      }
      return entries;
    } },
    clearTimeout: id => timers.delete(id), setTimeout: callback => { const id = ++timerId; timers.set(id, callback); return id; },
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/shop/config') {
        await onConfig?.();
        return { ok: true, json: async () => ({ enabled: true, sitekey: 'public-test-sitekey', version: 1, price_cents: 100, shipping_cents: 100, stock, stripe_publishable_key: stripeKey, stripe_checkout_enabled: Boolean(stripeKey), qr_enabled: qrEnabled, ...(packetaKey ? { packeta_api_key: packetaKey, cod_enabled: true } : {}) }) };
      }
      if (retryAfter && options.method === 'POST') return new Response(null, { status: 429, headers: { 'Retry-After': retryAfter } });
      if (url === '/api/shop/discount') return JSON.parse(options.body).discount_code === 'save'
        ? { ok: true, json: async () => ({ code: 'SAVE', discount_cents: 50 }) }
        : { ok: false, json: async () => ({ code: 'INVALID_DISCOUNT' }) };
      if (url === '/api/create-checkout-session') return sessionResponse || { ok: true, json: async () => ({ client_secret: 'cs_test_mock_secret' }) };
      if (url === '/api/orders' && soldOut) return { ok: false, status: 409, json: async () => ({ code: 'OUT_OF_STOCK' }) };
      const isClaim = url.endsWith('/claim-payment');
      if (isClaim && holdConfirmation) await new Promise(resolve => { releaseConfirmation = resolve; });
      const ok = succeed && !(isClaim && confirmFailures-- > 0);
      const order = isClaim ? { ...paymentOrder, status: 'claimed_payment' } : paymentOrder ? { ...paymentOrder } : { number: '123', total_cents: 200 };
      return { ok, status: ok ? 200 : 503, json: async () => ok ? { order } : { error: 'Please try again' } };
    },
  });
  vm.runInContext(orderSource, context);
  await context.checkoutInitialized;
  return { form, requests, scripts, browser, events, element, location, showPayment: context.showPayment,
    confirm: () => element('confirm-payment').events.click(), releaseConfirmation: () => releaseConfirmation(),
    verification: () => verificationOptions, expireTimer: () => Promise.all([...timers].map(([id, callback]) => { timers.delete(id); return callback(); })),
    submit: () => form.events.submit({ preventDefault() {}, currentTarget: form }) };
}

test('checkout swaps the input for Remove code and submits the applied code with the reviewed total', async () => {
  const app = await checkout({ lang: 'en' });
  const input = app.element('discount-code');
  const apply = () => app.element('discount-form').events.submit({ preventDefault() {} });
  input.value = 'wrong';
  await apply();
  assert.equal(app.element('discount-message').textContent, COPY.en.invalidCode);
  await app.submit();
  assert.ok(!app.requests.some(({ url }) => url === '/api/orders'));
  input.value = 'save';
  await apply();
  assert.deepEqual(JSON.parse(app.requests.at(-1).options.body), { discount_code: 'save', version: 1 });
  assert.match(app.element('order-total').textContent, /1\.50/);
  assert.equal(app.element('discount-apply').textContent, 'Remove code');
  assert.equal(app.element('discount-apply').disabled, false);
  assert.equal(input.hidden, true);
  assert.equal(input.disabled, true);
  assert.equal(app.element('discount-label').hidden, true);
  await apply();
  assert.match(app.element('order-total').textContent, /2\.00/);
  assert.equal(input.hidden, false);
  assert.equal(input.disabled, false);
  assert.equal(app.element('discount-label').hidden, false);
  assert.equal(input.value, '');
  input.value = 'save';
  await apply();
  await app.submit();
  const order = JSON.parse(app.requests.at(-1).options.body);
  assert.equal(order.discount_code, 'SAVE');
  assert.equal(order.expected_total_cents, 150);
  assert.equal('discount_cents' in order, false);
});

test('checkout uses Retry-After for localized order and discount submission limits', async () => {
  for (const [lang, retryAfter, message] of [
    ['cz', '60', 'Příliš mnoho pokusů o odeslání. Zkus to znovu za 1 minutu.'],
    ['en', '25', 'Too many submission attempts. Try again in 25 seconds.'],
  ]) {
    const app = await checkout({ lang, retryAfter });
    await app.submit();
    assert.equal(app.element('order-error').textContent, message);
    app.element('discount-code').value = 'SAVE';
    await app.element('discount-form').events.submit({ preventDefault() {} });
    assert.equal(app.element('discount-message').textContent, message);
  }
});

test('checkout handles a stale stock count and lets the customer select another colour', async () => {
  const app = await checkout({ stock: { blush: 1, black: 5 }, soldOut: true });
  assert.equal(app.element('order-submit').disabled, false);
  await app.submit();
  assert.equal(app.element('order-submit').disabled, true);
  assert.equal(app.element('order-stock').textContent, COPY.cz.outOfStock);
  assert.equal(app.element('order-delivery').hidden, true);
  await app.submit();
  assert.equal(app.requests.filter(({ url }) => url === '/api/orders').length, 1);
  app.element('order-colours').children.find(button => button.dataset.variant === 'black').events.click();
  assert.equal(app.element('order-submit').disabled, false);
  assert.equal(app.element('order-stock').textContent, '5 kusů skladem');
  assert.equal(app.element('order-delivery').hidden, false);
});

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

test('clicking Order during verification submits once automatically when verification finishes', async () => {
  const app = await checkout({ autoVerify: false });
  assert.equal(app.element('order-submit').disabled, false);
  await app.submit(); await app.submit();
  assert.equal(app.requests.length, 1, 'no order is sent without a verification token');
  assert.equal(app.element('order-error').textContent, COPY.cz.verifyPending);
  app.verification().callback('fresh-token'); await app.form.submission;
  assert.equal(app.requests.length, 2);
  assert.equal(JSON.parse(app.requests[1].options.body)['cf-turnstile-response'], 'fresh-token');
});

test('invalid mobile form fields produce a visible explanation rather than a silent blocked click', async () => {
  const app = await checkout();
  app.form.checkValidity = () => false;
  app.form.querySelector = () => ({ validationMessage: 'Please fill out this field.',
    closest: () => ({ querySelector: () => ({ textContent: 'Celé jméno' }) }) });
  await app.submit();
  assert.equal(app.requests.length, 1);
  assert.equal(app.element('order-error').hidden, false);
  assert.match(app.element('order-error').textContent, /Celé jméno.*Please fill out this field/);
  app.form.checkValidity = () => true;
  await app.submit(); assert.equal(app.requests.length, 2);
});

test('unchecked order confirmation is identified separately from completed Cloudflare verification', async () => {
  const app = await checkout();
  let focused = false;
  app.form.checkValidity = () => false;
  app.form.querySelector = () => ({ name: 'accept_terms', validationMessage: 'Please check this box.',
    focus: () => { focused = true; } });
  await app.submit();
  assert.equal(app.requests.length, 1, 'an unchecked confirmation must not place an order');
  assert.equal(app.element('order-error').hidden, false);
  assert.equal(app.element('order-error').textContent, COPY.cz.checkConsent);
  assert.match(app.element('order-error').textContent, /^Zaškrtni.*Potvrzuji správnost údajů/);
  assert.doesNotMatch(app.element('order-error').textContent, /Please check this box/);
  assert.equal(focused, true);
  app.form.checkValidity = () => true;
  await app.submit();
  assert.equal(app.requests.length, 2, 'confirmation permits checkout with the existing verification');
});

test('stalled verification offers retry and cancels the pending order until the user submits again', async () => {
  const app = await checkout({ autoVerify: false }); await app.submit(); app.expireTimer();
  assert.equal(app.element('verification-retry').hidden, false);
  assert.equal(app.element('order-error').textContent, COPY.cz.verifyFailed);
  app.verification().callback('late-token');
  assert.equal(app.requests.length, 1, 'late verification must not unexpectedly place the order');
  await app.submit(); assert.equal(app.requests.length, 2);
});

test('expired and failed verification clear old tokens before retrying an order', async () => {
  for (const name of ['expired-callback', 'error-callback', 'timeout-callback']) {
    const app = await checkout({ autoVerify: false });
    app.verification().callback('expired-token'); app.verification()[name]();
    await app.submit(); assert.equal(app.requests.length, 1);
    app.verification().callback('replacement-token'); await app.form.submission;
    assert.equal(JSON.parse(app.requests[1].options.body)['cf-turnstile-response'], 'replacement-token');
  }
});

test('optional bank controls cannot stop checkout on older HTML and credential failures release the order button', async () => {
  const app = await checkout({ missing: ['pay-in-bank', 'bank-payment', 'bank-payment-status'] });
  await app.submit(); assert.equal(app.requests.length, 2);
  const failed = await checkout({ credentialError: true }); await failed.submit();
  assert.equal(failed.element('order-submit').disabled, false);
  assert.equal(failed.element('order-error').textContent, 'Credentials unavailable');
});

const paymentOrder = { number: 'DS-0000001', variant: 'blush', payment_method: 'bank_transfer', status: 'awaiting_payment', due_date: '2099-12-01',
  price_cents: 149000, shipping_cents: 7900, total_cents: 156900, iban: 'CZ5855000000001265098001',
  variable_symbol: '260000001', spayd: 'SPD*1.0*ACC:CZ5855000000001265098001*AM:1569.00*CC:CZK*X-VS:260000001' };

test('card and COD remain selectable with QR hidden and disabled', async () => {
  const app = await checkout({ stripeKey: 'pk_test_fixture', packetaKey: '702e54adc2bbdef5' });
  assert.equal(app.element('online-options').hidden, false);
  assert.equal(app.element('order-card').checked, true);
  assert.equal(app.element('cod-option').hidden, false);
  assert.equal(app.element('order-cod').type, 'radio');
  assert.equal(app.element('qr-option').hidden, true);
  assert.equal(app.element('order-qr').disabled, true);
});

test('choosing QR instead of the default card shows the bank receipt without a Stripe session', async () => {
  const app = await checkout({ stripeKey: 'pk_test_fixture', qrEnabled: true, paymentOrder });
  assert.equal(app.element('online-options').hidden, false);
  assert.equal(app.element('order-card').checked, true);
  app.element('order-card').checked = false;
  app.element('order-qr').checked = true;
  app.element('order-qr').events.change();
  await app.submit();
  assert.equal(JSON.parse(app.requests.find(r => r.url === '/api/orders').options.body).payment_method, 'bank_transfer');
  assert.equal(app.element('payment-qr-panel').hidden, false);
  assert.equal(app.element('card-security').hidden, true);
  assert.equal(app.requests.some(r => r.url === '/api/create-checkout-session'), false);
});

test('a saved Stripe receipt resumes the expanded form and confirms once without exposing the receipt or customer', async () => {
  const stripeOrder = { ...paymentOrder, payment_method: 'stripe', test: true };
  let confirms = 0, confirmEvent, mounted;
  const handlers = {};
  const form = {
    on(name, callback) { handlers[name] = callback; },
    mount(selector) { mounted = selector; handlers.ready(); }, destroy() { mounted = null; },
  };
  const app = await checkout({ existing: capability, paymentOrder: stripeOrder, stripeKey: 'pk_test_example', lang: 'en',
    Stripe(key, { locale }) {
      assert.equal(key, 'pk_test_example'); assert.equal(locale, 'en');
      return { initCheckoutFormSdk({ clientSecret, appearance }) {
        assert.equal(clientSecret, 'cs_test_mock_secret'); assert.equal(appearance.theme, 'night');
        return {
          createForm({ layout, expressCheckout }) {
            assert.equal(layout, 'expanded');
            assert.equal(expressCheckout.paymentMethods.applePay, 'always');
            assert.equal(expressCheckout.paymentMethods.googlePay, 'always');
            return form;
          },
          async loadActions() { return { type: 'success', actions: { async confirm({ formConfirmEvent }) {
            confirms++; confirmEvent = formConfirmEvent;
            return { type: 'error', error: { message: 'Declined.' } };
          } } }; },
        };
      } };
    } });
  assert.equal(mounted, '#checkout-form');
  assert.equal(app.element('payment-title').textContent, COPY.en.stripeCardTitle);
  assert.equal(app.element('payment-details').hidden, true);
  assert.equal(app.element('test-banner').textContent, COPY.en.stripeTest);
  assert.equal(app.element('card-security').hidden, false);
  assert.equal(app.element('payment-qr-panel').hidden, true);
  assert.equal(app.element('confirm-payment').hidden, true);
  assert.doesNotMatch(JSON.stringify(receiptView(stripeOrder, 'en').details), /iban|recipient|260000001/);
  const sessionRequest = app.requests.find(r => r.url === '/api/create-checkout-session');
  assert.equal(sessionRequest.options.headers.Authorization, 'Bearer ' + capability.receipt_token);
  assert.equal(sessionRequest.options.method, 'POST');
  assert.equal(sessionRequest.options.redirect, 'error');
  assert.equal(sessionRequest.options.referrerPolicy, 'no-referrer');
  assert.equal(sessionRequest.options.cache, 'no-store');
  assert.deepEqual(JSON.parse(sessionRequest.options.body), { order_id: capability.request_id });
  assert.doesNotMatch(JSON.stringify([...app.browser.sessionStorage.values]), /_secret|Private/);
  const event = {};
  await Promise.all([handlers.confirm(event), handlers.confirm(event)]);
  assert.equal(confirms, 1); assert.equal(confirmEvent, event);
  assert.equal(app.element('order-error').textContent, COPY.en.stripeConfirmFailed + ' Declined.');
  await app.confirm();
  await app.element('refresh-order').events.click();
  assert.equal(app.requests.filter(r => r.url === '/api/create-checkout-session').length, 1);
  assert.ok(app.requests.every(r => r.url !== '/api/orders' && !r.url.endsWith('/claim-payment')));
  app.showPayment({ ...stripeOrder, status: 'paid' });
  assert.equal(mounted, null);
  app.showPayment({ ...stripeOrder, test: false });
  assert.equal(app.element('card-payment').hidden, false);
  assert.equal(app.element('card-security').hidden, true);
});

test('Stripe initialization failures preserve the saved order and can be retried', async () => {
  for (const lang of ['cz', 'en']) {
    const app = await checkout({ paymentOrder: { ...paymentOrder, payment_method: 'stripe', test: true },
      lang, stripeKey: 'pk_test_example', Stripe() { throw new Error('SDK unavailable'); } });
    await app.submit();
    assert.equal(app.element('card-payment-status').textContent, COPY[lang].stripeInitFailed);
    assert.equal(app.element('retry-payment-form').hidden, false);
    assert.ok(app.browser.sessionStorage.getItem(storageKey));
    await app.element('retry-payment-form').events.click();
    assert.equal(app.requests.filter(r => r.url === '/api/create-checkout-session').length, 2);
    assert.equal(app.requests.filter(r => r.url === '/api/orders').length, 1);
  }
});

test('checkout warms Stripe once, then retries a stalled script on the saved order', async () => {
  const stripeOrder = { ...paymentOrder, payment_method: 'stripe', test: true };
  let scriptLoads = 0;
  const app = await checkout({ paymentOrder: stripeOrder, stripeKey: 'pk_test_example',
    onStripeScript(script, window) {
      script.remove = () => {};
      if (++scriptLoads === 2) {
        window.Stripe = () => ({ initCheckoutFormSdk: () => ({
          createForm() {
            const handlers = {};
            return { on(name, callback) { handlers[name] = callback; }, mount() { handlers.ready(); } };
          },
          async loadActions() { return { type: 'success', actions: {} }; },
        }) });
        script.onload();
      }
    } });
  assert.equal(app.scripts.length, 1);
  assert.equal(app.scripts[0].async, true);
  assert.ok(app.requests.every(({ url }) => url !== '/api/create-checkout-session'));
  const submission = app.submit();
  await new Promise(setImmediate);
  assert.equal(app.scripts.length, 1);
  assert.equal(app.element('card-payment-status').textContent, COPY.cz.stripeLoading);
  await app.expireTimer();
  await submission;
  assert.equal(app.element('retry-payment-form').hidden, false);
  await app.element('retry-payment-form').events.click();
  assert.equal(app.scripts.length, 2);
  assert.equal(app.element('retry-payment-form').hidden, true);
  assert.equal(app.element('checkout-form').hidden, false);
  assert.equal(app.requests.filter(({ url }) => url === '/api/orders').length, 1);
});

test('a saved Stripe receipt starts script and session requests while config is pending', async () => {
  let releaseConfig, scriptStarted = false;
  const configReady = new Promise(resolve => { releaseConfig = resolve; });
  const app = await checkout({ existing: capability, paymentOrder: { ...paymentOrder, payment_method: 'stripe', test: true },
    stripeKey: 'pk_test_example', onConfig: () => configReady,
    onStripeScript(script, window) {
      scriptStarted = true;
      window.Stripe = () => { throw new Error('SDK unavailable'); };
      script.onload();
    },
    sessionResponse: { ok: true, async json() {
      assert.equal(scriptStarted, true);
      releaseConfig();
      return { client_secret: 'cs_test_mock_secret' };
    } } });
  assert.match(app.requests[0].url, /^\/api\/orders\//);
  assert.equal(app.element('card-payment-status').textContent, COPY.cz.stripeInitFailed);
});

test('a mounted form with stalled Stripe actions is removed and can be retried', async () => {
  let destroyed = false;
  const app = await checkout({ paymentOrder: { ...paymentOrder, payment_method: 'stripe', test: true },
    stripeKey: 'pk_test_example', Stripe: () => ({ initCheckoutFormSdk: () => ({
      createForm() {
        const handlers = {};
        return {
          on(name, callback) { handlers[name] = callback; },
          mount() { handlers.ready(); },
          destroy() { destroyed = true; },
        };
      },
      loadActions: () => new Promise(() => {}),
    }) }) });
  const submission = app.submit();
  await new Promise(setImmediate);
  assert.equal(app.element('checkout-form').hidden, false);
  assert.equal(app.element('card-payment-status').hidden, true);
  await app.expireTimer();
  await submission;
  assert.equal(destroyed, true);
  assert.equal(app.element('checkout-form').hidden, true);
  assert.equal(app.element('retry-payment-form').hidden, false);
});

test('Stripe checkout keeps stock available if this tab cannot save its return credentials', async () => {
  const app = await checkout({ stripeKey: 'pk_test_example' });
  app.browser.sessionStorage.setItem = () => { throw new Error('Storage disabled'); };
  await app.submit();
  assert.equal(app.element('order-error').textContent, COPY.cz.receiptStorageFailed);
  assert.equal(app.requests.filter(r => r.url === '/api/orders').length, 0);
});

test('a completed session awaiting its webhook sends the customer to the receipt', async () => {
  const app = await checkout({ existing: capability, paymentOrder: { ...paymentOrder, payment_method: 'stripe' },
    stripeKey: 'pk_test_example', Stripe() { throw new Error('A completed session must not mount a form'); },
    sessionResponse: { ok: false, status: 409, json: async () => ({ code: 'PAYMENT_PENDING' }) } });
  assert.equal(app.location.href, '/return');
});

test('return polls only the tab receipt until paid and ignores the session ID in the URL', async () => {
  const stripeOrder = { ...paymentOrder, payment_method: 'stripe', test: true };
  const settings = { pathname: '/return', search: '?session_id=cs_test_untrusted', paymentOrder: stripeOrder };
  const emptyTab = await checkout(settings);
  assert.equal(emptyTab.requests.length, 0);
  assert.equal(emptyTab.element('checkout-view').hidden, true);
  assert.equal(emptyTab.element('order-error').textContent, COPY.cz.missingReceipt);
  const app = await checkout({ ...settings, existing: capability });
  assert.equal(app.element('checkout-form').hidden, true);
  assert.equal(app.element('resume-payment').hidden, false);
  assert.equal(app.element('payment-status').textContent, COPY.cz.stripePending);
  stripeOrder.status = 'paid';
  await app.expireTimer();
  assert.equal(app.element('payment-status').textContent, COPY.cz.paid);
  assert.equal(app.element('resume-payment').hidden, true);
  await app.expireTimer();
  assert.equal(app.requests.length, 2);
  for (const { url, options } of app.requests) {
    assert.equal(url, '/api/orders/' + capability.request_id);
    assert.equal(options.headers.Authorization, 'Bearer ' + capability.receipt_token);
    assert.equal(options.method ?? 'GET', 'GET');
  }
});

test('the payment message can be copied exactly as shown to the customer', async () => {
  const message = 'DigiShot 260000001';
  const copied = [];
  const app = await checkout({ paymentOrder: { ...paymentOrder, message }, navigator: {
    clipboard: { async writeText(value) { copied.push(value); } },
  } });
  await app.submit();
  const row = app.element('payment-details').children.find(({ children: [label] }) => label.textContent === COPY.cz.message);
  const [text, button] = row.children[1].children;
  assert.equal(text.textContent, message);
  await button.events.click();
  assert.deepEqual(copied, [message]);
  assert.equal(button.textContent, COPY.cz.copied);
});

test('bank payment opens the chooser immediately with only the QR file and never marks the order paid', async () => {
  const sent = [];
  let finish;
  const app = await checkout({ paymentOrder, navigator: {
    canShare: data => data.files[0].type === 'image/png',
    share(data) { sent.push(data); return new Promise(resolve => { finish = resolve; }); },
  } });
  await app.submit();
  assert.equal(app.element('bank-payment').hidden, false);
  const button = app.element('pay-in-bank');
  const opening = button.events.click();
  assert.equal(sent.length, 1, 'share must run synchronously within the click, before activation expires');
  assert.equal(button.disabled, true);
  await button.events.click();
  assert.equal(sent.length, 1, 'a second click cannot open another chooser');
  assert.deepEqual(Object.keys(sent[0]), ['files']);
  assert.equal(sent[0].files[0].name, 'digishot-qr-platba.png');
  assert.equal(await sent[0].files[0].text(), 'payment QR bytes');
  finish(); await opening;
  assert.equal(button.disabled, false);
  assert.equal(app.element('bank-payment-status').textContent, COPY.cz.bankPayOpened);
  assert.equal(app.element('payment-status').textContent, COPY.cz.awaiting_payment);
  assert.equal(app.requests.length, 2, 'handoff must not change payment state via the API');
  assert.match(app.element('download-qr').href, /^data:image\/png;base64,/);
});

test('bank handoff is limited to mobile Safari and Android Chrome even when other browsers can share files', async () => {
  const desktopSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
  const cases = [
    [androidChrome, {}, true],
    [androidChrome, { userAgentData: { brands: [{ brand: 'Google Chrome' }] } }, true],
    [iphoneSafari, {}, true],
    [iphoneSafari.replace(/iPhone/g, 'iPad'), {}, true],
    [desktopSafari, { maxTouchPoints: 5 }, true],
    [desktopSafari, { maxTouchPoints: 0 }, false],
    [androidChrome.replace('Linux; Android 10; K', 'Windows NT 10.0; Win64; x64'), {}, false],
    [androidChrome + ' EdgA/143.0.0.0', {}, false],
    [androidChrome + ' OPR/92.0.0.0', {}, false],
    [androidChrome.replace('Chrome/', 'SamsungBrowser/28.0 Chrome/'), {}, false],
    [androidChrome.replace('Chrome/', 'Version/4.0 Chrome/'), {}, false],
    [androidChrome, { userAgentData: { brands: [{ brand: 'Chromium' }] } }, false],
    [iphoneSafari.replace('Version/18.0', 'CriOS/143.0.0.0'), {}, false],
    [iphoneSafari.replace('Version/18.0', 'FxiOS/143.0'), {}, false],
    [iphoneSafari.replace('Version/18.0', 'Version/13.0'), {}, false],
    ['Mozilla/5.0 (Android 16; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0', {}, false],
    ['', {}, false],
  ];
  for (const [userAgent, device, allowed] of cases) {
    let calls = 0;
    const app = await checkout({ paymentOrder, navigator: { ...device, userAgent, canShare: () => true, share: async () => { calls++; } } });
    await app.submit();
    assert.equal(app.element('bank-payment').hidden, !allowed, userAgent);
    await app.element('pay-in-bank').events.click();
    assert.equal(calls, Number(allowed), userAgent);
    assert.equal(app.element('payment-qr-panel').hidden, false);
    assert.match(app.element('download-qr').href, /^data:image\/png;base64,/);
  }
});

test('unsupported or blocked file sharing hides bank handoff and leaves QR download available', async () => {
  for (const navigator of [{}, { share() {} }, { share() {}, canShare: () => false },
    { share() {}, canShare() { throw new Error('Policy blocked'); } }]) {
    const app = await checkout({ paymentOrder, navigator }); await app.submit();
    assert.equal(app.element('bank-payment').hidden, true);
    assert.equal(app.element('payment-qr-panel').hidden, false);
    assert.match(app.element('download-qr').href, /^data:image\/png;base64,/);
    let downloads = 0;
    app.element('download-qr').click = () => { downloads++; };
    await app.element('pay-in-bank').events.click();
    assert.equal(downloads, 0, 'an unsupported bank handoff must not trigger a download');
    assert.equal(app.element('bank-payment-status').textContent, '');
    assert.equal(app.element('payment-status').textContent, COPY.cz.awaiting_payment);
    assert.equal(app.requests.length, 2, 'unsupported handoff cannot change payment state');
  }
});

test('cancelling the chooser stays silent; errors offer QR fallback and allow retry', async () => {
  const navigator = { canShare: () => true, share: async () => { throw { name: 'AbortError' }; } };
  const app = await checkout({ paymentOrder, navigator }); await app.submit();
  const button = app.element('pay-in-bank'), status = app.element('bank-payment-status');
  await button.events.click();
  assert.equal(status.textContent, ''); assert.equal(button.disabled, false);
  navigator.share = async () => { throw { name: 'NotAllowedError' }; };
  await button.events.click();
  assert.equal(status.textContent, COPY.cz.bankPayFailed); assert.equal(button.disabled, false);
  navigator.share = async () => {};
  await button.events.click();
  assert.equal(status.textContent, COPY.cz.bankPayOpened);
});

test('paid, shipped, cancelled and expired receipts clear the file and ignore a stale handoff result', async () => {
  for (const update of [{ status: 'paid' }, { status: 'shipped' }, { status: 'cancelled' }, { due_date: '2000-01-01' }]) {
    let finish, calls = 0;
    const app = await checkout({ paymentOrder, navigator: { canShare: () => true,
      share() { calls++; return new Promise(resolve => { finish = resolve; }); },
    } });
    await app.submit();
    const button = app.element('pay-in-bank'), opening = button.events.click();
    app.showPayment({ ...paymentOrder, ...update }, false);
    finish(); await opening;
    assert.equal(app.element('bank-payment').hidden, true);
    assert.equal(app.element('bank-payment-status').textContent, '');
    await button.events.click(); assert.equal(calls, 1);
  }
});

test('checkout saves the order immediately and I paid reports payment without resending contact details', async () => {
  const app = await checkout({ paymentOrder, holdConfirmation: true });
  await app.submit();
  assert.equal(app.requests.filter(request => request.url === '/api/orders').length, 1);
  const button = app.element('confirm-payment');
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, COPY.cz.iPaid);
  assert.equal(app.element('refresh-order').hidden, false);
  const saving = app.confirm();
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, COPY.cz.reportingPayment);
  await app.confirm();
  assert.equal(app.requests.filter(request => request.url === '/api/orders').length, 1);
  const request = app.requests.at(-1);
  const credentials = JSON.parse(app.requests[1].options.body);
  assert.equal(request.url, `/api/orders/${credentials.request_id}/claim-payment`);
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.Authorization, `Bearer ${credentials.receipt_token}`);
  assert.equal(request.options.body, undefined);
  assert.equal(request.options.redirect, 'error');
  assert.equal(request.options.referrerPolicy, 'no-referrer');
  app.releaseConfirmation(); await saving;
  assert.equal(button.hidden, true);
  assert.equal(app.element('payment-title').textContent, COPY.cz.paymentReportedTitle);
  assert.equal(app.element('payment-status').textContent, COPY.cz.claimed_payment);
  assert.equal(app.element('refresh-order').hidden, false);
  assert.equal(app.requests.length, 3, 'the current page handles confirmation without navigation or reloading');
  assert.doesNotMatch(JSON.stringify([...app.browser.sessionStorage.values]), /Private|private@|777123456/);
});

test('a failed payment claim leaves the order awaiting payment and can be retried', async () => {
  const app = await checkout({ paymentOrder, confirmFailures: 1 }); await app.submit();
  await app.confirm();
  assert.equal(app.element('confirm-payment').disabled, false);
  assert.equal(app.element('confirm-payment').textContent, COPY.cz.iPaid);
  assert.equal(app.element('payment-status').textContent, COPY.cz.awaiting_payment);
  assert.equal(app.element('order-error').textContent, 'Please try again');
  await app.confirm();
  assert.equal(app.element('payment-status').textContent, COPY.cz.claimed_payment);
  assert.equal(app.element('order-error').hidden, true);
  assert.equal(app.requests.filter(request => request.url === '/api/orders').length, 1);
  const writes = app.requests.filter(request => request.url.endsWith('/claim-payment'));
  assert.equal(writes.length, 2);
  assert.equal(writes[0].url, writes[1].url);
});

test('leaving checkout keeps the saved payment view and clears customer data from the back/forward snapshot', async () => {
  const app = await checkout({ paymentOrder }); await app.submit();
  app.events.pagehide();
  assert.equal(app.requests.length, 2);
  assert.equal(app.element('payment-view').hidden, false);
  assert.equal(app.element('checkout-view').hidden, true);
  assert.deepEqual(app.form.values, {});
});

test('switching to Slovakia clears the Czech pickup point and submits the Slovak Z-BOX with COD', async () => {
  const app = await checkout({
    packetaKey: '702e54adc2bbdef5',
    Packeta: { Widget: { pick(key, callback, { country, vendors }) {
      assert.deepEqual(JSON.parse(JSON.stringify(vendors)), [{ country, group: 'zbox' }, { country }]);
      callback(country === 'sk'
        ? { id: '999', name: 'Z-BOX Bratislava', street: 'Hlavná 1', city: 'Bratislava', zip: '81101', country }
        : { id: '79', name: 'Z-BOX Praha', street: 'Dlouhá 1', city: 'Praha', zip: '11000', country });
    } } },
  });
  const pick = app.element('packeta-pick');
  await pick.events.click();
  assert.equal(app.element('packeta-point-id').value, '79');
  const country = app.element('order-country');
  app.form.values.country = country.value = 'SK';
  country.events.change();
  assert.equal(app.element('packeta-point-id').value, '');
  await app.submit();
  assert.equal(app.element('order-error').textContent, COPY.cz.packetaRequired);
  await pick.events.click();
  assert.equal(app.element('cod-option').hidden, false);
  const cod = app.element('order-cod');
  cod.checked = true;
  cod.events.change();
  assert.match(read('../public/order/index.html'), /id="order-cod"[^>]+name="payment_method" value="cod"/);
  await app.submit();
  const sent = JSON.parse(app.requests.find(r => r.url === '/api/orders').options.body);
  assert.equal(sent.country, 'SK');
  assert.equal(sent.packeta_point_id, '999');
  assert.equal(sent.postal_code, '811 01');
  assert.equal(sent.payment_method, 'cod');
});

test('Packeta widget validates the selected country, retries load errors, and clears state on submit/pagehide', async () => {
  const pickCalls = [];
  let scriptAttempts = 0;
  let nextPoint = { id: '79', name: 'Z-BOX Praha 4, Budějovická', street: 'Budějovická 1667/64', city: 'Praha 4', zip: '14000', country: 'cz' };
  const app = await checkout({
    packetaKey: '702e54adc2bbdef5',
    onPacketaScript(script, window) {
      script.remove = () => {};
      if (++scriptAttempts === 1) {
        script.onerror();
        return;
      }
      window.Packeta = { Widget: { pick(apiKey, cb, options) {
        pickCalls.push({ apiKey, options });
        cb(nextPoint);
      } } };
      script.onload();
    },
  });
  assert.equal(app.element('packeta-picker').hidden, false);
  assert.equal(app.element('manual-shipping').hidden, true);
  assert.equal(app.scripts[0].src, 'https://widget.packeta.com/v6/www/js/library.js');
  assert.equal(app.scripts[0].referrerPolicy, 'no-referrer');

  // Cannot submit without picking a Z-BOX / pickup point.
  await app.submit();
  assert.equal(app.element('order-error').textContent, COPY.cz.packetaRequired);
  assert.equal(app.requests.filter(r => r.url === '/api/orders').length, 0);

  // Reject non-CZ point safely.
  nextPoint = { id: '999', name: 'Slovak box', street: 'Hlavná 1', city: 'Bratislava', zip: '81101', country: 'sk' };
  await app.element('packeta-pick').events.click();
  assert.equal(app.element('packeta-status').textContent, COPY.cz.packetaInvalid);
  assert.equal(app.element('packeta-selected').hidden, true);

  // Select a valid Czech Z-BOX and submit.
  nextPoint = { id: '79', name: 'Z-BOX Praha 4, Budějovická', street: 'Budějovická 1667/64', city: 'Praha 4', zip: '14000', country: 'cz' };
  await app.element('packeta-pick').events.click();
  assert.equal(pickCalls[1].apiKey, '702e54adc2bbdef5');
  assert.deepEqual(JSON.parse(JSON.stringify(pickCalls[1].options.vendors)), [{ country: 'cz', group: 'zbox' }, { country: 'cz' }]);
  assert.equal(app.element('packeta-selected').hidden, false);
  assert.equal(app.element('packeta-selected-name').textContent, 'Z-BOX Praha 4, Budějovická');
  assert.equal(app.element('packeta-pick').textContent, COPY.cz.packetaChange);

  await app.submit();
  const orderReq = app.requests.find(r => r.url === '/api/orders');
  const sent = JSON.parse(orderReq.options.body);
  assert.equal(sent.packeta_point_id, '79');
  assert.equal(sent.packeta_point_name, 'Z-BOX Praha 4, Budějovická');
  assert.equal(sent.street, 'Budějovická 1667/64');
  assert.equal(sent.city, 'Praha 4');
  assert.equal(sent.postal_code, '140 00');
  assert.equal(sent.country, 'CZ');
  assert.equal(app.element('packeta-selected').hidden, true);
});
