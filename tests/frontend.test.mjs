import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { generateCriticalCss } from '../scripts/critical-css.mjs';
import { IMAGE_ASSETS as manifest, setResponsiveImage } from '../public/images.js';
import { VARIANTS } from '../public/product.js';
import { I18N } from '../public/i18n.js';
import { isValidEmail, showEmailError, priceText } from '../public/signup.js';

const controller = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

class Element {
  constructor(id, hidden = false) {
    this.id = id;
    this.tagName = id.toUpperCase();
    this.events = new Map();
    this.value = '';
    this.innerText = '';
    this.disabled = false;
    this.style = {};
    this.children = [];
    this.isConnected = true;
    this.inert = false;
    this.tabIndex = /(?:btn|input|gallery-card)$/.test(id) ? 0 : -1;
    this.dataset = {};
    const classes = new Set(hidden ? ['hidden'] : []);
    this.classList = {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
      toggle(name, force = !classes.has(name)) {
        if (force) classes.add(name);
        else classes.delete(name);
      }
    };
  }
  addEventListener(name, callback) {
    if (!this.events.has(name)) this.events.set(name, []);
    this.events.get(name).push(callback);
  }
  async emit(name, details = {}) {
    const event = {
      target: this, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...details
    };
    for (const callback of this.events.get(name) || []) await callback.call(this, event);
    return event;
  }
  getClientRects() {
    return this.classList.contains('hidden') || this.parentElement?.getClientRects().length === 0 ? [] : [{}];
  }
  querySelectorAll() {
    return this.children.flatMap(child => [child, ...child.querySelectorAll()]).filter(child => child.tabIndex >= 0 && !child.disabled);
  }
  querySelector() { return null; }
  getAttribute(name) { return name.startsWith('data-') ? this.dataset[name.slice(5)] : this[name]; }
  setAttribute(name, value) {
    if (name.startsWith('data-')) this.dataset[name.slice(5)] = value;
    else this[name] = value;
  }
  contains(element) { return this === element || this.children.some(child => child.contains(element)); }
  closest(selector) {
    if ((selector === '[inert]' && this.inert) || (selector === 'picture' && this.tagName === 'PICTURE')) return this;
    return this.parentElement?.closest(selector) || null;
  }
  focus() { this.ownerDocument.activeElement = this; }
  remove() { this.removed = true; }
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const reply = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const success = () => reply(200, { success: true, message: 'If your email is registered, you will receive waitlist updates.' });

async function orderBrowser({ configError = false, hostname = 'trydigishot.com', search = '', stored = {}, succeeds = false } = {}) {
  const elements = new Map([
    'order-form', 'order-email-input', 'order-submit-btn', 'order-error-msg',
    'order-turnstile', 'order-turnstile-status', 'order-turnstile-retry', 'order-phone-input',
    'order-submit-btn-text', 'order-success-view', 'order-success-title', 'order-success-text', 'order-header-block'
  ].map(id => [id, new Element(id)]));
  elements.get('order-email-input').value = 'tester@example.com';
  const state = { widget: null, resets: [], posts: [] };
  const storage = new Map(Object.entries(stored));
  const document = Object.assign(new Element('document'), {
    documentElement: new Element('html'),
    getElementById: id => elements.get(id) || null,
    querySelectorAll: () => []
  });
  for (const element of elements.values()) {
    element.ownerDocument = document;
    element.scrollIntoView = () => {};
  }
  const context = vm.createContext({
    document, I18N, URLSearchParams, AbortSignal, isValidEmail, showEmailError, priceText,
    getPreference: key => storage.get(key) || null,
    hasAcknowledgement: () => storage.get('digishot_waitlist_acknowledgement') === 'true',
    initPreferences: callbacks => { state.preferences = callbacks; },
    sound: { playClick() {}, playShutter() {} }, fireConfetti() {},
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    sessionStorage: { getItem: () => null },
    window: {
      location: { search, hostname },
      turnstile: {
        render: (_, options) => { state.widget = options; return 0; },
        reset: id => state.resets.push(id)
      }
    },
    fetch: async (url, options) => {
      if (url === '/api/waitlist/config') return configError ? reply(503, {}) : reply(200, { sitekey: 'public-key' });
      state.posts.push(JSON.parse(options.body));
      if (succeeds) return success();
      return reply(400, { success: false, error: 'Verification expired' });
    }
  });
  const source = readFileSync(new URL('../public/order/order.js', import.meta.url), 'utf8');
  vm.runInContext(source.replace(/^import .*;$/gm, ''), context);
  await document.emit('DOMContentLoaded');
  await flush();
  return { elements, state, storage, document };
}

test('signup validation rejects malformed domains consistently and currency stays independent of language', () => {
  for (const value of ['', 'not-an-email', 'person@.com', 'person@host', 'person@host..com', `${'a'.repeat(250)}@example.com`]) {
    assert.equal(isValidEmail(value), false, value);
  }
  assert.equal(isValidEmail(' tester+drop@example.com '), true);
  assert.equal(priceText(I18N.cz.orderDiscountBadge, 'EUR'), 'Sleva 20 % (60 €)');
  assert.equal(priceText(I18N.en.orderDiscountBadge, 'CZK'), '20% OFF (1 490 Kč)');
});

test('order validates before posting, preserves color and phone, and translates success after signup', async () => {
  const { elements, state, storage, document } = await orderBrowser({ search: '?variant=purple', succeeds: true });
  state.widget.callback('token');
  const email = elements.get('order-email-input');
  email.value = 'person@.com';
  await elements.get('order-form').emit('submit');
  assert.equal(state.posts.length, 0);
  assert.equal(document.activeElement, email);
  assert.equal(email.getAttribute('aria-invalid'), 'true');
  email.value = 'tester@example.com';
  elements.get('order-phone-input').value = '+420 777 123 456';
  await elements.get('order-form').emit('submit');
  assert.equal(state.posts[0].variant, 'purple');
  assert.equal(state.posts[0].phone, '+420 777 123 456');
  assert.equal(storage.get('digishot_waitlist_acknowledgement'), 'true');
  assert.equal(document.activeElement, elements.get('order-success-title'));
  state.preferences.onLanguage('en');
  assert.equal(elements.get('order-success-text').innerText, I18N.en.orderSuccessText.replace('{barva}', 'Purple').replace('{email}', 'tester@example.com'));
});

test('order restores an acknowledged request without opening signup or verification', async () => {
  const { elements, state } = await orderBrowser({ stored: { digishot_waitlist_acknowledgement: 'true' } });
  assert.equal(elements.get('order-form').classList.contains('hidden'), true);
  assert.equal(elements.get('order-success-view').classList.contains('hidden'), false);
  assert.equal(state.widget, null);
});

test('order signup uses the backend action and requires a fresh token after failure', async () => {
  const { elements, state } = await orderBrowser();
  const submit = elements.get('order-submit-btn');
  assert.equal(state.widget.action, 'waitlist_signup');
  assert.equal(submit.disabled, true);
  state.widget.callback('first-token');
  assert.equal(submit.disabled, false);
  await elements.get('order-form').emit('submit');
  assert.equal(state.posts[0]['cf-turnstile-response'], 'first-token');
  assert.deepEqual(state.resets, [0]);
  assert.equal(submit.disabled, true);
  await elements.get('order-form').emit('submit');
  assert.equal(state.posts.length, 1);
  state.widget.callback('fresh-token');
  assert.equal(submit.disabled, false);
  await elements.get('order-form').emit('submit');
  assert.equal(state.posts[1]['cf-turnstile-response'], 'fresh-token');
});

test('order manual retry clears the previous token even with widget ID zero', async () => {
  const { elements, state } = await orderBrowser();
  state.widget.callback('old-token');
  await elements.get('order-turnstile-retry').emit('click');
  assert.deepEqual(state.resets, [0]);
  assert.equal(elements.get('order-submit-btn').disabled, true);
  await elements.get('order-form').emit('submit');
  assert.equal(state.posts.length, 0);
});

test('order config failure keeps local signup disabled instead of fabricating a token', async () => {
  const { elements, state } = await orderBrowser({ configError: true, hostname: 'localhost' });
  assert.equal(elements.get('order-submit-btn').disabled, true);
  await elements.get('order-form').emit('submit');
  assert.equal(state.posts.length, 0);
});

async function browser({ lang = 'cz', scriptError = false, configError = false, countError = false, count = 0, stored = {}, readyState = 'complete', idleSupported = true, autoRefreshCount = true } = {}) {
  const elements = new Map([
    'hero-waitlist-form', 'hero-email-input', 'hero-submit-btn', 'footer-newsletter-form', 'footer-email-input',
    'waitlist-modal', 'modal-waitlist-form', 'modal-success-view', 'modal-success-close-btn', 'modal-close-btn',
    'modal-name-input', 'modal-email-input', 'modal-submit-btn', 'modal-submit-btn-text',
    'footer-privacy', 'modal-privacy-prefix', 'modal-privacy-link', 'modal-privacy-suffix', 'modal-unsubscribe-note',
    'modal-error-msg', 'modal-turnstile', 'modal-turnstile-status', 'modal-turnstile-retry', 'modal-success-note',
    'modal-success-title', 'modal-success-subtitle', 'hero-success-card',
    'hero-vip-details', 'modal-vip-details', 'hero-signup-acknowledgement',
    'hero-acknowledgement-title', 'hero-acknowledgement-message',
    'hero-remaining-drop-spots', 'modal-remaining-spots', 'hero-success-remaining-spots', 'mobile-remaining-spots',
    'hero-vip-badge-num', 'hero-vip-pass-num', 'modal-vip-badge-num', 'modal-vip-number',
    'hero-success-edition-name', 'modal-confirmed-variant', 'variant-reserve-btn-label',
    'lang-en-btn', 'lang-cz-btn', 'open-waitlist-modal-btn', 'order-label',
    'lightbox-modal', 'lightbox-close-btn', 'lightbox-img', 'lightbox-title', 'gallery-card'
  ].map(id => [id, new Element(id, ['waitlist-modal', 'lightbox-modal', 'hero-success-card', 'modal-success-view', 'modal-error-msg', 'modal-turnstile-retry', 'hero-signup-acknowledgement'].includes(id))]));
  const storage = new Map([['digishot_lang', lang], ...Object.entries(stored)]);
  const requests = [];
  const scripts = [];
  const resets = [];
  const state = { widget: null, post: success, scriptError, configError, countError, count };
  const backgroundTasks = [];
  const window = Object.assign(new Element('window'), {
    setTimeout: callback => backgroundTasks.push(callback)
  });
  if (idleSupported) window.requestIdleCallback = callback => backgroundTasks.push(callback);
  const runBackgroundTasks = async () => {
    for (const callback of backgroundTasks.splice(0)) callback();
    await flush();
  };
  const turnstile = {
    ready: () => {
      throw new Error('Remove async/defer from the Turnstile api.js script tag before using turnstile.ready().');
    },
    render: (container, options) => {
      assert.equal(container.id, 'modal-turnstile');
      state.widget = options;
      return 'widget-1';
    },
    reset: id => resets.push(id)
  };
  const languageButtons = ['en', 'cz'].map(language => {
    const button = elements.get(`lang-${language}-btn`);
    button.dataset.lang = language;
    return button;
  });
  elements.get('gallery-card').dataset = { img: 'shot1-lightbox', title: 'Gallery shot' };
  elements.get('modal-privacy-link').tabIndex = 0;
  const matches = new Map([
    ['.lang-option-btn', languageButtons], ['.btn-order-label', [elements.get('order-label')]],
    ['.open-waitlist-modal-btn', [elements.get('open-waitlist-modal-btn')]], ['.gallery-card', [elements.get('gallery-card')]]
  ]);
  const document = Object.assign(new Element('document'), {
    readyState,
    documentElement: new Element('html'),
    body: new Element('body'),
    activeElement: null,
    getElementById: id => elements.get(id) || null,
    querySelectorAll: selector => matches.get(selector) || [],
    querySelector: selector => matches.get(selector)?.[0] || null,
    createElement: tag => Object.assign(new Element(tag), { ownerDocument: document }),
    head: {
      appendChild(script) {
        scripts.push(script);
        queueMicrotask(() => {
          if (state.scriptError) script.onerror();
          else {
            window.turnstile = turnstile;
            script.onload();
          }
        });
      }
    }
  });
  const attach = (parent, children) => {
    parent.children = children.map(id => typeof id === 'string' ? elements.get(id) : id);
    for (const child of parent.children) child.parentElement = parent;
  };
  attach(elements.get('hero-waitlist-form'), ['hero-email-input', 'hero-submit-btn']);
  attach(elements.get('modal-waitlist-form'), [
    'modal-name-input', 'modal-email-input', 'modal-submit-btn',
    'modal-turnstile', 'modal-turnstile-status', 'modal-turnstile-retry', 'modal-error-msg', 'modal-privacy-link'
  ]);
  attach(elements.get('modal-success-view'), ['modal-success-close-btn']);
  attach(elements.get('waitlist-modal'), ['modal-close-btn', 'modal-waitlist-form', 'modal-success-view']);
  const lightboxPicture = new Element('picture');
  attach(lightboxPicture, ['lightbox-img']);
  attach(elements.get('lightbox-modal'), ['lightbox-close-btn', lightboxPicture]);
  const background = new Element('main');
  const alreadyInert = new Element('already-inert');
  alreadyInert.inert = true;
  attach(background, ['hero-waitlist-form', 'hero-success-card', 'open-waitlist-modal-btn', 'gallery-card', ...languageButtons]);
  attach(document.body, [background, alreadyInert, 'waitlist-modal', 'lightbox-modal']);
  for (const element of [...elements.values(), document.documentElement, document.body, background, alreadyInert]) {
    element.ownerDocument = document;
  }
  const context = vm.createContext({
    window, document, console, AbortSignal, setTimeout, clearTimeout,
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/waitlist/config') return state.configError ? reply(503, {}) : reply(200, { sitekey: 'configured-public-sitekey' });
      if (options?.method === 'POST') return state.post(JSON.parse(options.body));
      return state.countError ? reply(503, {}) : reply(200, { stats: { totalSignups: state.count } });
    }
  });
  const modules = new Map();
  const loadModule = url => {
    const identifier = url.href;
    if (!modules.has(identifier)) {
      modules.set(identifier, new vm.SourceTextModule(readFileSync(url, 'utf8'), { context, identifier }));
    }
    return modules.get(identifier);
  };
  const entry = loadModule(new URL('../public/app.js', import.meta.url));
  await entry.link((specifier, referencing) => loadModule(new URL(specifier, referencing.identifier)));
  await entry.evaluate();
  if (autoRefreshCount) await runBackgroundTasks();
  elements.get('modal-name-input').value = 'Tester';
  elements.get('hero-email-input').value = 'tester@example.com';
  const open = async () => {
    await elements.get('hero-waitlist-form').emit('submit');
    await flush();
  };
  return {
    elements, storage, requests, scripts, resets, state, open, document, window, background, alreadyInert, runBackgroundTasks,
    setLanguage: language => elements.get(`lang-${language}-btn`).emit('click'),
    posts: () => requests.filter(request => request.options?.method === 'POST')
  };
}

test('loads managed verification only on modal open and blocks a signup without a token', async () => {
  const app = await browser();
  assert.equal(app.requests.some(request => request.url === '/api/waitlist/config'), false);
  assert.equal(app.scripts.length, 0);
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
  await app.open();
  assert.equal(app.state.widget.action, 'waitlist_signup');
  assert.equal(app.state.widget.sitekey, 'configured-public-sitekey');
  assert.equal(app.state.widget.language, 'cs');
  assert.equal(app.scripts[0].src, 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
  await app.elements.get('modal-waitlist-form').emit('submit');
  assert.equal(app.posts().length, 0);
  assert.equal(app.resets.length, 1);
  assert.match(app.elements.get('modal-error-msg').innerText, /Nejdřív.*ověření/);
});

test('a cold async Turnstile load allows registration on the first attempt without refreshing', async () => {
  const app = await browser();
  await app.open();
  assert.equal(app.scripts.length, 1);
  assert.equal(app.scripts[0].async, true);
  assert.ok(app.state.widget, 'The first script load must render verification');
  assert.equal(app.elements.get('modal-turnstile-retry').classList.contains('hidden'), true);
  app.state.widget.callback('first-token');
  assert.equal(app.elements.get('modal-submit-btn').disabled, false);
  await app.elements.get('modal-waitlist-form').emit('submit');
  assert.equal(app.posts().length, 1);
  assert.equal(JSON.parse(app.posts()[0].options.body)['cf-turnstile-response'], 'first-token');
  assert.equal(app.elements.get('modal-success-view').classList.contains('hidden'), false);
});

test('expired and replayed verification clears tokens; a fresh token permits a successful retry', async () => {
  const app = await browser({ lang: 'en' });
  await app.open();
  app.state.widget.callback('expired-token');
  assert.equal(app.elements.get('modal-submit-btn').disabled, false);
  assert.equal(app.elements.get('modal-turnstile').classList.contains('hidden'), true);
  app.state.widget['expired-callback']();
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
  assert.equal(app.elements.get('modal-turnstile').classList.contains('hidden'), false);
  assert.match(app.elements.get('modal-turnstile-status').innerText, /expired or was already used/);
  app.state.widget.callback('replayed-token');
  app.state.post = () => reply(400, { code: 'TURNSTILE_EXPIRED', error: 'Czech server error' });
  await app.elements.get('modal-waitlist-form').emit('submit');
  assert.equal(JSON.parse(app.posts()[0].options.body)['cf-turnstile-response'], 'replayed-token');
  assert.match(app.elements.get('modal-error-msg').innerText, /expired or was already used/);
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
  assert.equal(app.resets.length, 2);
  app.state.widget.callback('fresh-token');
  app.state.post = success;
  await app.elements.get('modal-waitlist-form').emit('submit');
  assert.equal(JSON.parse(app.posts()[1].options.body)['cf-turnstile-response'], 'fresh-token');
  assert.equal(app.resets.length, 3);
  assert.equal(app.elements.get('modal-success-view').classList.contains('hidden'), false);
  assert.equal(app.storage.get('digishot_waitlist_acknowledgement'), 'true');
  assert.equal(app.storage.has('digishot_vip_pass'), false);
  assert.match(app.elements.get('modal-success-subtitle').innerText, /We\'ll let you know when the first drop is ready!/);
});

test('network failures refresh verification and simultaneous submission handlers produce one request', async () => {
  const app = await browser();
  await app.open();
  app.state.widget.callback('first-token');
  let rejectPost;
  app.state.post = () => new Promise((resolve, reject) => { rejectPost = reject; });
  const pending = app.elements.get('modal-waitlist-form').emit('submit');
  await app.elements.get('modal-waitlist-form').emit('submit');
  assert.equal(app.posts().length, 1);
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
  rejectPost(new Error('Connection failed'));
  await pending;
  assert.equal(app.resets.length, 1);
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
  app.state.widget.callback('retry-token');
  app.state.post = success;
  await app.elements.get('modal-waitlist-form').emit('submit');
  assert.equal(app.posts().length, 2);
  assert.equal(app.resets.length, 2);
});

test('server validation outages do not claim that the successful widget failed to load', async () => {
  for (const lang of ['cz', 'en']) {
    const app = await browser({ lang });
    await app.open();
    app.state.widget.callback('completed-token');
    assert.equal(app.elements.get('modal-turnstile').classList.contains('hidden'), true);
    app.state.post = () => reply(503, { code: 'TURNSTILE_UNAVAILABLE' });
    await app.elements.get('modal-waitlist-form').emit('submit');
    const message = app.elements.get('modal-error-msg').innerText;
    assert.match(message, lang === 'en' ? /server cannot check/ : /Server teď nemůže zkontrolovat/);
    assert.doesNotMatch(message, /could not load|nepodařilo načíst/);
    assert.equal(app.elements.get('modal-turnstile').classList.contains('hidden'), false);
    assert.equal(app.elements.get('modal-submit-btn').disabled, true);
    assert.equal(app.elements.get('modal-success-view').classList.contains('hidden'), true);
    assert.equal(app.storage.has('digishot_vip_pass'), false);
    app.state.widget.callback('fresh-token');
    assert.equal(app.elements.get('modal-turnstile').classList.contains('hidden'), true);
    assert.equal(app.elements.get('modal-submit-btn').disabled, false);
  }
});

test('successful submissions acknowledge the request without displaying or saving registration details', async () => {
  for (const lang of ['cz', 'en']) {
    const app = await browser({ lang });
    await app.open();
    app.state.widget.callback('completed-token');
    app.state.count = 10;
    app.state.post = () => reply(200, {
      success: true, alreadyRegistered: true,
      data: { vip_number: 42, variant: 'sage' }, stats: { totalSignups: 1 }, discount_code: 'DROP20TEST'
    });
    await app.elements.get('modal-waitlist-form').emit('submit');
    await flush();
    assert.equal(app.elements.get('modal-success-view').classList.contains('hidden'), false);
    assert.match(app.elements.get('modal-success-title').innerText, lang === 'en' ? /Request received|already on|You're on the list/ : /Požadavek jsme přijali|Jsi na listu/);
    assert.match(app.elements.get('modal-success-subtitle').innerText, lang === 'en' ? /We\'ll let you know when the first drop is ready!/ : /Až bude první drop, dáme ti vědět!/);
    assert.equal(app.elements.get('hero-vip-details').classList.contains('hidden'), true);
    assert.equal(app.elements.get('modal-vip-details').classList.contains('hidden'), true);
    assert.equal(app.elements.get('hero-signup-acknowledgement').classList.contains('hidden'), false);
    assert.equal(app.elements.get('modal-vip-number').innerText, '--');
    assert.equal(app.storage.get('digishot_waitlist_acknowledgement'), 'true');
    assert.equal(app.storage.has('digishot_vip_pass'), false);
    assert.equal(app.storage.get('digishot_waitlist_display_count_v1'), '10');
    assert.equal(app.elements.get('hero-remaining-drop-spots').innerText, lang === 'en' ? '10 people already waiting' : 'Na waitlistu už nás je 10');
    await app.elements.get('modal-close-btn').emit('click');
    await app.open();
    assert.equal(app.posts().length, 1);
    assert.match(app.elements.get('modal-success-title').innerText, lang === 'en' ? /Request received|already on|You're on the list/ : /Požadavek jsme přijali|Jsi na listu/);
    assert.equal(app.requests.filter(request => request.url === '/api/waitlist' && !request.options?.method).length, 2);
  }
});

test('an unsuccessful or malformed success body does not acknowledge registration', async () => {
  for (const payload of [{ success: false }, {}, { data: { vip_number: 42 } }]) {
    const app = await browser();
    await app.open();
    app.state.widget.callback('completed-token');
    app.state.post = () => reply(200, payload);
    await app.elements.get('modal-waitlist-form').emit('submit');
    assert.equal(app.elements.get('modal-success-view').classList.contains('hidden'), true);
    assert.equal(app.elements.get('modal-error-msg').classList.contains('hidden'), false);
    assert.equal(app.storage.has('digishot_waitlist_acknowledgement'), false);
  }
});

test('configuration failure fails closed and visible refresh retries configuration', async () => {
  const app = await browser({ configError: true });
  await app.open();
  assert.equal(app.scripts.length, 0);
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
  assert.match(app.elements.get('modal-turnstile-status').innerText, /nepodařilo načíst/);
  assert.equal(app.elements.get('modal-turnstile-retry').classList.contains('hidden'), false);
  app.state.configError = false;
  await app.elements.get('modal-turnstile-retry').emit('click');
  await flush();
  assert.equal(app.state.widget.action, 'waitlist_signup');
  app.state.widget.callback('good-token');
  assert.equal(app.elements.get('modal-submit-btn').disabled, false);
});

test('script and widget errors fail closed and let the user refresh verification', async () => {
  const app = await browser({ scriptError: true, lang: 'en' });
  await app.open();
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
  assert.equal(app.scripts[0].removed, true);
  assert.match(app.elements.get('modal-turnstile-status').innerText, /could not load/);
  app.state.scriptError = false;
  await app.elements.get('modal-turnstile-retry').emit('click');
  await flush();
  assert.equal(app.scripts.length, 2);
  app.state.widget.callback('token');
  app.state.widget['error-callback']();
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
  assert.match(app.elements.get('modal-turnstile-status').innerText, /Verification failed/);
  await app.elements.get('modal-turnstile-retry').emit('click');
  assert.equal(app.resets.length, 1);
  app.state.widget.callback('fresh-token');
  assert.equal(app.elements.get('modal-submit-btn').disabled, false);
});

test('footer opens the protected modal with the supplied email', async () => {
  const app = await browser();
  app.elements.get('footer-email-input').value = 'footer@example.com';
  await app.elements.get('footer-newsletter-form').emit('submit');
  await flush();
  assert.equal(app.elements.get('modal-email-input').value, 'footer@example.com');
  assert.equal(app.elements.get('waitlist-modal').classList.contains('hidden'), false);
  assert.equal(app.elements.get('footer-newsletter-form').classList.contains('hidden'), false);
  assert.equal(app.posts().length, 0);
  assert.equal(app.state.widget.action, 'waitlist_signup');
});

test('a saved VIP pass restores membership and reopens without loading verification', async () => {
  const app = await browser({
    lang: 'en',
    stored: { digishot_vip_pass: JSON.stringify({ passNumber: 42, variant: 'purple', alreadyRegistered: true }) }
  });
  assert.equal(app.elements.get('hero-waitlist-form').classList.contains('hidden'), true);
  assert.equal(app.elements.get('hero-success-card').classList.contains('hidden'), false);
  assert.equal(app.elements.get('hero-vip-pass-num').innerText, '42');
  assert.equal(app.elements.get('modal-vip-number').innerText, '42');
  assert.equal(app.elements.get('hero-success-edition-name').innerText, VARIANTS.purple.name);
  assert.equal(app.elements.get('order-label').innerText, 'My VIP Pass ★');
  await app.elements.get('open-waitlist-modal-btn').emit('click');
  await flush();
  assert.equal(app.elements.get('modal-waitlist-form').classList.contains('hidden'), true);
  assert.equal(app.elements.get('modal-success-view').classList.contains('hidden'), false);
  assert.equal(app.document.activeElement, app.elements.get('modal-success-close-btn'));
  assert.match(app.elements.get('modal-success-title').innerText, /already on/);
  assert.equal(app.requests.some(request => request.url === '/api/waitlist/config'), false);
  assert.equal(app.scripts.length, 0);
  assert.equal(app.posts().length, 0);
});

test('a saved request acknowledgement reopens without claiming a VIP pass or loading verification', async () => {
  const app = await browser({
    lang: 'en',
    stored: { digishot_waitlist_acknowledgement: 'true' }
  });
  assert.equal(app.elements.get('hero-waitlist-form').classList.contains('hidden'), true);
  assert.equal(app.elements.get('hero-signup-acknowledgement').classList.contains('hidden'), false);
  assert.equal(app.elements.get('hero-vip-details').classList.contains('hidden'), true);
  assert.equal(app.elements.get('order-label').innerText, 'Request received ✓');
  await app.elements.get('open-waitlist-modal-btn').emit('click');
  await flush();
  assert.equal(app.elements.get('modal-success-view').classList.contains('hidden'), false);
  assert.equal(app.elements.get('modal-vip-details').classList.contains('hidden'), true);
  assert.equal(app.document.activeElement, app.elements.get('modal-success-close-btn'));
  assert.match(app.elements.get('modal-success-subtitle').innerText, /We\'ll let you know when the first drop is ready!/);
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].url, '/api/waitlist');
  assert.equal(app.scripts.length, 0);
});

test('count refresh waits for page load and idle time while cached counts render immediately', async () => {
  const app = await browser({
    lang: 'en', readyState: 'interactive', autoRefreshCount: false,
    count: 74, stored: { digishot_waitlist_display_count_v1: '42' }
  });
  assert.equal(app.elements.get('hero-remaining-drop-spots').innerText, '42 people already waiting');
  await app.runBackgroundTasks();
  assert.equal(app.requests.length, 0);
  await app.window.emit('load');
  assert.equal(app.requests.length, 0);
  await app.runBackgroundTasks();
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].url, '/api/waitlist');
  assert.equal(app.requests[0].options.priority, 'low');
  assert.equal(app.elements.get('hero-remaining-drop-spots').innerText, '74 people already waiting');
  assert.equal(app.storage.get('digishot_waitlist_display_count_v1'), '74');
});

test('count refresh also runs after load without requestIdleCallback', async () => {
  for (const readyState of ['interactive', 'complete']) {
    const app = await browser({ readyState, idleSupported: false, autoRefreshCount: false, count: 10 });
    assert.equal(app.requests.length, 0);
    if (readyState === 'interactive') {
      await app.runBackgroundTasks();
      assert.equal(app.requests.length, 0);
      await app.window.emit('load');
    }
    assert.equal(app.requests.length, 0);
    await app.runBackgroundTasks();
    assert.equal(app.requests.length, 1);
    assert.equal(app.elements.get('hero-remaining-drop-spots').innerText, 'Na waitlistu už nás je 10');
  }
});

test('count failures restore the cached total and fresh counts replace the cache', async () => {
  const cached = await browser({ lang: 'en', countError: true, stored: { digishot_waitlist_display_count_v1: '42' } });
  await flush();
  assert.equal(cached.elements.get('hero-remaining-drop-spots').innerText, '42 people already waiting');
  assert.equal(cached.elements.get('mobile-remaining-spots').innerText, '42 people already waiting');
  await cached.setLanguage('cz');
  assert.equal(cached.elements.get('modal-remaining-spots').innerText, 'Na waitlistu už nás je 42');
  assert.equal(cached.storage.get('digishot_waitlist_display_count_v1'), '42');

  const fresh = await browser({ lang: 'en', count: 74, stored: { digishot_waitlist_display_count_v1: '42' } });
  await flush();
  assert.equal(fresh.elements.get('hero-remaining-drop-spots').innerText, '74 people already waiting');
  assert.equal(fresh.storage.get('digishot_waitlist_display_count_v1'), '74');
});

test('legacy raw count caches are ignored and server display counts render unchanged', async () => {
  const app = await browser({
    lang: 'en', autoRefreshCount: false,
    stored: { digishot_total_signups: '149' }, count: 74
  });
  assert.equal(app.elements.get('hero-remaining-drop-spots').innerText, '0 people already waiting');
  await app.runBackgroundTasks();
  for (const id of ['hero-remaining-drop-spots', 'modal-remaining-spots', 'hero-success-remaining-spots', 'mobile-remaining-spots']) {
    assert.equal(app.elements.get(id).innerText, '74 people already waiting');
  }
  assert.equal(app.storage.get('digishot_waitlist_display_count_v1'), '74');
});

test('language changes translate verification states without replacing or losing its token', async () => {
  const app = await browser();
  await app.open();
  const widget = app.state.widget;
  assert.match(app.elements.get('modal-turnstile-status').innerText, /Dokonči/);
  await app.setLanguage('en');
  assert.match(app.elements.get('modal-turnstile-status').innerText, /Complete the security verification/);
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
  widget.callback('preserved-token');
  await app.setLanguage('cz');
  assert.match(app.elements.get('modal-turnstile-status').innerText, /ověření je hotové/);
  assert.equal(app.elements.get('modal-submit-btn').disabled, false);
  assert.equal(app.elements.get('modal-turnstile').classList.contains('hidden'), true);
  await app.setLanguage('en');
  await app.elements.get('modal-waitlist-form').emit('submit');
  assert.equal(JSON.parse(app.posts()[0].options.body)['cf-turnstile-response'], 'preserved-token');
  assert.equal(app.scripts.length, 1);
  assert.equal(app.requests.filter(request => request.url === '/api/waitlist/config').length, 1);
});

test('language changes preserve and translate a successful request acknowledgement', async () => {
  const app = await browser();
  await app.open();
  app.state.widget.callback('signup-token');
  await app.elements.get('modal-waitlist-form').emit('submit');
  const savedAcknowledgement = app.storage.get('digishot_waitlist_acknowledgement');
  assert.equal(app.document.activeElement, app.elements.get('modal-success-close-btn'));
  await app.setLanguage('en');
  assert.equal(app.document.documentElement.lang, 'en');
  assert.equal(app.storage.get('digishot_lang'), 'en');
  assert.match(app.elements.get('modal-success-title').innerText, /Request received|You're on the list/);
  assert.match(app.elements.get('modal-success-subtitle').innerText, /We\'ll let you know when the first drop is ready!/);
  assert.equal(app.elements.get('order-label').innerText, 'Request received ✓');
  assert.equal(app.elements.get('variant-reserve-btn-label').innerText, 'Request received ✓');
  assert.equal(app.elements.get('hero-success-remaining-spots').innerText, '0 people already waiting');
  await app.setLanguage('cz');
  assert.match(app.elements.get('modal-success-title').innerText, /Požadavek jsme přijali|Jsi na listu/);
  assert.equal(app.elements.get('order-label').innerText, 'Požadavek přijat ✓');
  assert.equal(app.elements.get('modal-success-view').classList.contains('hidden'), false);
  assert.equal(app.elements.get('modal-waitlist-form').classList.contains('hidden'), true);
  assert.equal(app.storage.get('digishot_waitlist_acknowledgement'), savedAcknowledgement);
  assert.equal(app.posts().length, 1);
});

test('privacy links and signup notice follow the current language without losing form inputs', async () => {
  const app = await browser();
  await app.open();
  const name = app.elements.get('modal-name-input');
  const email = app.elements.get('modal-email-input');
  name.value = 'Tester';
  email.value = 'tester@example.com';
  for (const lang of ['en', 'cz']) {
    await app.setLanguage(lang);
    for (const id of ['footer-privacy', 'modal-privacy-link']) {
      assert.equal(app.elements.get(id).getAttribute('href'), `/privacy.html?lang=${lang}`);
      assert.match(app.elements.get(id).innerText, lang === 'en' ? /Privacy Policy/ : /ochrany osobních údajů/);
    }
    assert.match(app.elements.get('modal-privacy-prefix').innerText, lang === 'en' ? /consent.*emails/ : /souhlasíš.*e-mailů/);
    assert.match(app.elements.get('modal-privacy-suffix').innerText, lang === 'en' ? /withdraw/ : /odvolat/);
    assert.equal(name.value, 'Tester');
    assert.equal(email.value, 'tester@example.com');
    assert.equal(app.elements.get('waitlist-modal').classList.contains('hidden'), false);
  }
  const markup = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(markup, /<a\b[^>]*href="\/privacy\.html\?lang=cz"[^>]*id="footer-privacy"/);
  assert.match(markup, /<a\b[^>]*target="_blank"[^>]*rel="noopener"[^>]*id="modal-privacy-link"/);
});

test('privacy page uses the requested or saved language even when browser storage is unavailable', () => {
  const script = readFileSync(new URL('../public/privacy.js', import.meta.url), 'utf8');
  for (const [search, stored, blocked, expected] of [
    ['?lang=en', 'cz', false, 'en'],
    ['?lang=cz', 'en', false, 'cz'],
    ['', 'en', false, 'en'],
    ['?lang=unknown', 'unknown', false, 'cz'],
    ['?lang=en', null, true, 'en'],
  ]) {
    const languages = ['cz', 'en'];
    const articles = languages.map(language => Object.assign(new Element(`privacy-${language}`), { dataset: { policyLanguage: language } }));
    const links = languages.map(language => Object.assign(new Element(language), { dataset: { policyLocale: language } }));
    const backLink = new Element('privacy-back-link');
    const document = {
      documentElement: new Element('html'),
      getElementById: () => backLink,
      querySelectorAll: selector => selector === '[data-policy-language]' ? articles : links,
    };
    const storage = new Map([['digishot_lang', stored], ['digishot_theme', 'dark']]);
    vm.runInNewContext(script, {
      document, URLSearchParams,
      window: { location: { search } },
      localStorage: {
        getItem(key) { if (blocked) throw new Error('Storage unavailable'); return storage.get(key); },
        setItem(key, value) { if (blocked) throw new Error('Storage unavailable'); storage.set(key, value); },
      },
    });
    assert.equal(document.documentElement.lang, expected === 'en' ? 'en' : 'cs');
    assert.match(document.title, expected === 'en' ? /Privacy Policy/ : /Zásady ochrany/);
    assert.match(backLink.textContent, expected === 'en' ? /Back to/ : /Zpět na/);
    assert.deepEqual(articles.filter(article => !article.hidden).map(article => article.dataset.policyLanguage), [expected]);
    assert.equal(links.find(link => link.dataset.policyLocale === expected).getAttribute('aria-current'), 'true');
    if (!blocked) {
      assert.equal(storage.get('digishot_lang'), expected);
      assert.equal(document.documentElement.classList.contains('dark'), true);
    }
  }
});

test('both dialogs trap keyboard focus, restore the opener and restore background state', async () => {
  const app = await browser();
  const waitlist = app.elements.get('waitlist-modal');
  const opener = app.elements.get('open-waitlist-modal-btn');
  await opener.emit('click');
  await flush();
  assert.equal(app.document.activeElement, app.elements.get('modal-email-input'));
  assert.equal(app.background.inert, true);
  assert.equal(app.document.body.classList.contains('overflow-hidden'), true);
  const first = app.elements.get('modal-close-btn');
  const last = app.elements.get('modal-privacy-link');
  first.focus();
  assert.equal((await app.document.emit('keydown', { key: 'Tab', shiftKey: true })).defaultPrevented, true);
  assert.equal(app.document.activeElement, last);
  assert.equal((await app.document.emit('keydown', { key: 'Tab' })).defaultPrevented, true);
  assert.equal(app.document.activeElement, first);
  opener.focus();
  await app.document.emit('focusin', { target: opener });
  assert.equal(app.document.activeElement, first);
  assert.equal((await app.document.emit('keydown', { key: 'Escape' })).defaultPrevented, true);
  assert.equal(waitlist.classList.contains('hidden'), true);
  assert.equal(app.document.activeElement, opener);
  assert.equal(app.background.inert, false);
  assert.equal(app.alreadyInert.inert, true);
  assert.equal(app.document.body.classList.contains('overflow-hidden'), false);

  const gallery = app.elements.get('gallery-card');
  await gallery.emit('click');
  const close = app.elements.get('lightbox-close-btn');
  assert.equal(app.document.activeElement, close);
  assert.equal(app.elements.get('lightbox-modal').classList.contains('hidden'), false);
  assert.equal(app.background.inert, true);
  assert.equal(app.document.body.classList.contains('overflow-hidden'), true);
  assert.equal(app.elements.get('lightbox-img').src, manifest['shot1-lightbox'].src);
  for (const shiftKey of [false, true]) {
    const tab = await app.document.emit('keydown', { key: 'Tab', shiftKey });
    assert.equal(tab.defaultPrevented, true);
    assert.equal(app.document.activeElement, close);
  }
  await app.document.emit('keydown', { key: 'Escape' });
  assert.equal(app.elements.get('lightbox-modal').classList.contains('hidden'), true);
  assert.equal(app.document.activeElement, gallery);
  assert.equal(app.background.inert, false);
  assert.equal(app.alreadyInert.inert, true);
  assert.equal(app.document.body.classList.contains('overflow-hidden'), false);
});

// Responsive image assets and dynamic source selection.
{
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('fonts are local WOFF2 subsets with Czech support and versioned caching', () => {
  assert.doesNotMatch(html, /fonts\.(?:googleapis|gstatic)\.com/);
  const fontFaces = readFileSync(new URL('../src/fonts.css', import.meta.url), 'utf8');
  assert.equal((fontFaces.match(/@font-face/g) || []).length, 4);
  assert.equal((fontFaces.match(/font-display: swap/g) || []).length, 4);
  assert.equal((fontFaces.match(/font-weight: 400 800/g) || []).length, 4);
  for (const match of fontFaces.matchAll(/url\(\/([^)]*\.woff2)\)/g)) {
    const path = match[1];
    const data = readFileSync(new URL(`../public/${path}`, import.meta.url));
    assert.equal(data.subarray(0, 4).toString(), 'wOF2');
    assert.ok(html.includes(`href="/${path}" as="font" type="font/woff2" crossorigin`));
  }
  assert.match(fontFaces, /unicode-range: U\+0100-/);
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(headers.includes('/assets/fonts/*.woff2\n  Cache-Control: public, max-age=31536000, immutable'));
  for (const family of ['plus-jakarta-sans', 'jetbrains-mono']) {
    assert.match(readFileSync(new URL(`../public/assets/fonts/${family}-OFL.txt`, import.meta.url), 'utf8'), /SIL OPEN FONT LICENSE/);
  }
});

test('inline critical styles stay in sync with source and full CSS has a no-script fallback', async () => {
  for (const page of ['index.html', 'privacy.html']) {
    const markup = readFileSync(new URL(`../public/${page}`, import.meta.url), 'utf8');
    const inline = markup.match(/<style id="critical-styles">([\s\S]*?)<\/style>/)?.[1];
    assert.ok(inline?.length > 0);
    const regenerated = await generateCriticalCss({
      html: markup,
      styles: readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8'),
      fonts: readFileSync(new URL('../src/fonts.css', import.meta.url), 'utf8'),
    });
    assert.equal(inline, regenerated);
    if (page === 'index.html') assert.ok(inline.includes('.min-h-screen{'));
    assert.ok(inline.includes('.overflow-hidden{overflow:hidden}'));
    const withJavaScript = markup.replace(/<noscript>[\s\S]*?<\/noscript>/g, '');
    assert.doesNotMatch(withJavaScript, /<link\b[^>]*\brel="stylesheet"/);
    assert.match(markup, /<link id="deferred-styles" rel="preload" href="\/?styles\.min\.css" as="style">/);
    assert.match(markup, /<script src="\/?styles\.js" defer><\/script>/);
    assert.doesNotMatch(markup, /\son(?:load|click|error)\s*=/i);
    assert.match(markup, /<noscript><link rel="stylesheet" href="\/?styles\.min\.css"><\/noscript>/);
  }
});

test('every responsive candidate exists and preserves its original image basename', () => {
  assert.equal(Object.keys(manifest).length, 13);
  for (const [key, asset] of Object.entries(manifest)) {
    assert.ok(asset.webp.includes(asset.src));
    for (const format of ['avif', 'webp']) {
      const widths = [];
      for (const candidate of asset[format].split(', ')) {
        const [path, descriptor] = candidate.split(' ');
        assert.match(descriptor, /^\d+w$/);
        const width = Number(descriptor.slice(0, -1));
        let expected;
        if (key.startsWith('camera-')) {
          expected = `assets/cameras/${width === 928 ? '' : `${width}/`}${key}.${format}`;
        } else {
          const stem = key.split('-')[0];
          const directory = key.endsWith('-card') ? `thumbnails/${width}/` : width === 1600 ? '' : `${width}/`;
          expected = `assets/gallery/${directory}${stem}.${format}`;
        }
        assert.equal(path, expected);
        const bytes = readFileSync(new URL(`../public/${path}`, import.meta.url));
        assert.equal(bytes.subarray(format === 'webp' ? 8 : 4, 12).toString().slice(0, 4), format === 'webp' ? 'WEBP' : 'ftyp');
        widths.push(width);
      }
      assert.deepEqual(widths, [...widths].sort((a, b) => a - b));
      assert.equal(widths.at(-1), asset.width);
    }
  }
});

test('static pictures match the dynamic manifest and lightbox files are deferred', () => {
  const pictures = [...html.matchAll(/<picture data-image="([^"]+)"[^>]*>([\s\S]*?)<\/picture>/g)];
  assert.equal(pictures.length, 5);
  for (const [, key, picture] of pictures) {
    const asset = manifest[key];
    assert.ok(picture.includes(`type="image/avif" srcset="${asset.avif}"`));
    assert.ok(picture.includes(`type="image/webp" srcset="${asset.webp}"`));
    assert.ok(picture.includes(`src="${asset.src}"`));
    assert.match(picture, /loading="lazy"/);
    assert.match(picture, /decoding="async"/);
    assert.ok(picture.includes(`width="${asset.width}" height="${asset.height}"`));
  }
  assert.doesNotMatch(html, /assets\/(?:gallery\/shot\d\.JPG|cameras\/camera-[a-z]+\.png)/);
  assert.doesNotMatch(html.match(/<img id="lightbox-img"[^>]*>/)[0], /\bsrc(?:set)?=/);
  for (let shot = 1; shot <= 4; shot++) {
    assert.ok(html.includes(`data-img="shot${shot}-lightbox"`));
  }
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  for (const directory of ['cameras', 'gallery']) {
    assert.ok(headers.includes(`/assets/${directory}/*\n  Cache-Control: public, max-age=0, must-revalidate`));
  }
  assert.doesNotMatch(html + controller, /assets\/optimized\//);
});

test('switching an image replaces both formats, responsive candidates and dimensions', () => {
  const sources = [{ type: 'image/avif' }, { type: 'image/webp' }];
  const picture = { dataset: {}, querySelectorAll: () => sources };
  const image = { closest: () => picture };
  for (const key of ['camera-purple', 'camera-black', 'camera-pink', 'shot2-lightbox', 'shot4-lightbox']) {
    setResponsiveImage(image, key);
    assert.equal(picture.dataset.image, key);
    assert.equal(sources[0].srcset, manifest[key].avif);
    assert.equal(sources[1].srcset, manifest[key].webp);
    assert.equal(image.srcset, manifest[key].webp);
    assert.equal(image.src, manifest[key].src);
    assert.equal(image.sizes, manifest[key].sizes);
    assert.equal(image.width, manifest[key].width);
    assert.equal(image.height, manifest[key].height);
  }
  assert.equal(VARIANTS.blush.image, 'camera-pink');
});

}
