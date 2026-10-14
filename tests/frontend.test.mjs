import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const controller = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

class Element {
  constructor(id, hidden = false) {
    this.id = id;
    this.events = new Map();
    this.value = '';
    this.innerText = '';
    this.disabled = false;
    this.style = {};
    this.children = [];
    this.isConnected = true;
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
  addEventListener(name, callback) { this.events.set(name, callback); }
  async emit(name) {
    await this.events.get(name)?.call(this, { target: this, preventDefault() {} });
  }
  getClientRects() { return this.classList.contains('hidden') ? [] : [{}]; }
  querySelectorAll() { return []; }
  focus() {}
  remove() { this.removed = true; }
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const reply = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const success = () => reply(200, { data: { vip_number: 1, variant: 'blush' }, stats: { totalSignups: 1 }, discount_code: 'DROP20' });

function browser({ lang = 'cz', scriptError = false, configError = false } = {}) {
  const elements = new Map([
    'hero-waitlist-form', 'hero-email-input', 'hero-submit-btn', 'footer-newsletter-form', 'footer-email-input',
    'waitlist-modal', 'modal-waitlist-form', 'modal-success-view', 'modal-success-close-btn', 'modal-close-btn',
    'modal-name-input', 'modal-email-input', 'modal-phone-input', 'modal-submit-btn', 'modal-submit-btn-text',
    'modal-error-msg', 'modal-turnstile', 'modal-turnstile-status', 'modal-turnstile-retry', 'modal-success-note'
  ].map(id => [id, new Element(id, ['waitlist-modal', 'modal-success-view', 'modal-error-msg', 'modal-turnstile-retry'].includes(id))]));
  const storage = new Map([['digishot_lang', lang]]);
  const requests = [];
  const scripts = [];
  const resets = [];
  const state = { widget: null, post: success, scriptError, configError };
  const window = {};
  const turnstile = {
    ready: callback => callback(),
    render: (container, options) => {
      assert.equal(container.id, 'modal-turnstile');
      state.widget = options;
      return 'widget-1';
    },
    reset: id => resets.push(id)
  };
  const document = {
    readyState: 'complete',
    documentElement: new Element('html'),
    body: new Element('body'),
    activeElement: null,
    getElementById: id => elements.get(id) || null,
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener() {},
    createElement: tag => new Element(tag),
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
  };
  document.body.children = [elements.get('hero-waitlist-form'), elements.get('waitlist-modal')];
  const context = vm.createContext({
    window, document, console, AbortSignal, setTimeout, clearTimeout,
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/waitlist/config') return state.configError ? reply(503, {}) : reply(200, { sitekey: 'configured-public-sitekey' });
      if (options?.method === 'POST') return state.post(JSON.parse(options.body));
      return reply(200, { stats: { totalSignups: 0 } });
    }
  });
  vm.runInContext(controller, context);
  elements.get('modal-name-input').value = 'Tester';
  elements.get('modal-phone-input').value = '+420123456789';
  elements.get('hero-email-input').value = 'tester@example.com';
  const open = async () => {
    await elements.get('hero-waitlist-form').emit('submit');
    await flush();
  };
  return { elements, storage, requests, scripts, resets, state, open, posts: () => requests.filter(request => request.options?.method === 'POST') };
}

test('loads managed verification only on modal open and blocks a signup without a token', async () => {
  const app = browser();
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

test('expired and replayed verification clears tokens; a fresh token permits a successful retry', async () => {
  const app = browser({ lang: 'en' });
  await app.open();
  app.state.widget.callback('expired-token');
  assert.equal(app.elements.get('modal-submit-btn').disabled, false);
  app.state.widget['expired-callback']();
  assert.equal(app.elements.get('modal-submit-btn').disabled, true);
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
  assert.equal(JSON.parse(app.storage.get('digishot_vip_pass')).passNumber, 1);
  assert.match(app.elements.get('modal-success-note').innerText, /will email/);
});

test('network failures refresh verification and simultaneous submission handlers produce one request', async () => {
  const app = browser();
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

test('configuration failure fails closed and visible refresh retries configuration', async () => {
  const app = browser({ configError: true });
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
  const app = browser({ scriptError: true, lang: 'en' });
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
  const app = browser();
  app.elements.get('footer-email-input').value = 'footer@example.com';
  await app.elements.get('footer-newsletter-form').emit('submit');
  await flush();
  assert.equal(app.elements.get('modal-email-input').value, 'footer@example.com');
  assert.equal(app.elements.get('waitlist-modal').classList.contains('hidden'), false);
  assert.equal(app.elements.get('footer-newsletter-form').classList.contains('hidden'), false);
  assert.equal(app.posts().length, 0);
  assert.equal(app.state.widget.action, 'waitlist_signup');
});
