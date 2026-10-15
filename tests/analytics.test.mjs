import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/analytics.js', import.meta.url), 'utf8');
const measurementId = 'G-MD685Y3XDW';
const flag = `ga-disable-${measurementId}`;
const revocationKey = 'digishot_analytics_revoked_at';

class Events {
  events = new Map();
  addEventListener(name, callback) {
    if (!this.events.has(name)) this.events.set(name, []);
    this.events.get(name).push(callback);
  }
  emit(name, detail = {}) {
    for (const callback of this.events.get(name) || []) callback({ currentTarget: this, ...detail });
  }
}

function browser({ origin = 'https://trydigishot.com', cmp, cookie, cookieAccess = true, storageAccess = true } = {}) {
  const scripts = [];
  const deletions = [];
  const intervals = new Map();
  const storageWrites = [];
  const cookies = new Map(Object.entries(cookie || {}));
  const storage = new Map();
  const controls = new Map([
    'cookie-settings-btn', 'cookie-withdraw-btn', 'cookie-controls-status',
  ].map(id => {
    const classes = new Set(['hidden']);
    return [id, Object.assign(new Events(), {
      dataset: {}, textContent: '', disabled: false, focus() {}, setAttribute() {},
      classList: {
        remove: name => classes.delete(name), add: name => classes.add(name), contains: name => classes.has(name),
        toggle(name, force) { if (force) classes.add(name); else classes.delete(name); },
      },
    })];
  }));
  let reloads = 0;
  let renews = 0;
  let serial = 0;
  const document = Object.assign(new Events(), {
    documentElement: { lang: 'cs' },
    getElementById: id => controls.get(id) || scripts.find(script => script.id === id && !script.removed) || null,
    head: { appendChild: script => scripts.push(script) },
    createElement: () => ({
      attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; },
      remove() { this.removed = true; },
    }),
  });
  Object.defineProperty(document, 'cookie', {
    get() {
      if (!cookieAccess) throw new Error('Cookie access blocked');
      return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    },
    set(value) {
      if (!cookieAccess) throw new Error('Cookie access blocked');
      assert.match(value, /Max-Age=0; Path=\/; SameSite=Lax; Secure/);
      deletions.push(value);
      cookies.delete(value.split('=')[0]);
    },
  });
  const window = Object.assign(new Events(), {
    location: { origin, hostname: new URL(origin).hostname, reload: () => { reloads++; } },
    Cookiebot: cmp,
    cookieStore: new Events(),
    localStorage: {
      getItem(key) {
        if (!storageAccess) throw new Error('Storage blocked');
        return storage.get(key) || null;
      },
      setItem(key, value) {
        if (!storageAccess) throw new Error('Storage blocked');
        storageWrites.push({ key, value });
        storage.set(key, value);
      },
    },
    setInterval(callback) { const id = ++serial; intervals.set(id, callback); return id; },
    clearInterval: id => intervals.delete(id),
  });
  const context = vm.createContext({ window, document });
  vm.runInContext(source, context);

  function consent({ statistics = true, preferences = false, marketing = false, method = 'explicit', hasResponse = true, value = `consent-${++serial}` } = {}) {
    window.Cookiebot = {
      hasResponse, consent: { statistics, preferences, marketing, method },
      renew: () => { renews++; },
      hide() {},
      submitCustomConsent(preferences, statistics, marketing) {
        this.hasResponse = true;
        this.consent = { preferences, statistics, marketing, method: 'explicit' };
        cookies.set('CookieConsent', `consent-${++serial}`);
        window.emit('CookiebotOnConsentReady');
      },
      withdraw() {
        cookies.delete('CookieConsent');
        this.hasResponse = false;
        this.consent.statistics = false;
        window.emit('CookiebotOnDecline');
      },
    };
    if (value !== null) cookies.set('CookieConsent', value);
    window.emit('CookiebotOnConsentReady');
    return window.Cookiebot;
  }

  return {
    window, document, scripts, cookies, deletions, controls, intervals, storageWrites, storage, consent,
    google: () => scripts.filter(script => script.src.startsWith('https://www.googletagmanager.com/')),
    commands: () => JSON.parse(JSON.stringify(Array.from(window.dataLayer || [], command => Array.from(command)))),
    reloads: () => reloads,
    renews: () => renews,
    tick: () => [...intervals.values()].forEach(callback => callback()),
  };
}

test('only Cookiebot loads before consent; no Google globals, requests or queue exist', () => {
  const app = browser();
  assert.equal(app.scripts.length, 1);
  const cmp = app.scripts[0];
  assert.equal(cmp.src, 'https://consent.cookiebot.com/uc.js');
  assert.equal(cmp.attributes['data-cbid'], '29116e68-7642-4e34-aa5c-e79caadd5215');
  assert.equal(cmp.attributes['data-level'], 'strict');
  assert.equal(cmp.attributes['data-type'], undefined);
  assert.equal(cmp.attributes['data-consentmode'], 'disabled');
  assert.equal(cmp.attributes['data-blockingmode'], 'none');
  assert.equal(cmp.referrerPolicy, 'no-referrer');
  assert.equal(app.window[flag], true);
  assert.equal(app.window.gtag, undefined);
  assert.equal(app.window.dataLayer, undefined);
  for (const event of ['CookiebotOnAccept', 'CookiebotOnLoad', 'CookiebotOnConsentReady', 'focus', 'pageshow']) app.window.emit(event);
  app.controls.get('cookie-settings-btn').emit('click');
  assert.equal(app.google().length, 0);
});

test('accept events, other categories, implied consent and malformed consent cannot enable GA', () => {
  for (const consent of [
    { statistics: false, preferences: true, marketing: true },
    { statistics: 'true' }, { hasResponse: false }, { hasResponse: 'true' },
    { method: 'implied' }, { method: null }, { value: null }, { value: '' },
  ]) {
    const app = browser();
    app.consent(consent);
    app.window.emit('CookiebotOnAccept');
    assert.equal(app.google().length, 0, JSON.stringify(consent));
    assert.equal(app.window[flag], true);
    assert.equal(app.window.dataLayer, undefined);
  }
});

test('explicit statistics consent loads one Google script and queues initial config before script execution', () => {
  const app = browser();
  app.consent();
  assert.equal(app.google().length, 1);
  const script = app.google()[0];
  assert.equal(script.src, `https://www.googletagmanager.com/gtag/js?id=${measurementId}`);
  assert.equal(script.referrerPolicy, 'no-referrer');
  assert.equal(app.window[flag], false);
  assert.equal(app.commands().filter(command => command[0] === 'config').length, 1);
  script.onload();
  assert.equal(app.window[flag], false);
  assert.equal(app.commands().filter(command => command[0] === 'config').length, 1);
  for (const event of ['CookiebotOnAccept', 'CookiebotOnLoad', 'CookiebotOnConsentReady', 'focus']) app.window.emit(event);
  app.tick();
  assert.equal(app.google().length, 1);
  assert.equal(app.commands().filter(command => command[0] === 'config').length, 1);
});

test('saved explicit consent works even when the CMP became ready before the controller', () => {
  const app = browser({
    cmp: { hasResponse: true, consent: { method: 'explicit', statistics: true } },
    cookie: { CookieConsent: 'saved-explicit-consent' },
  });
  assert.equal(app.google().length, 1);
  app.google()[0].onload();
  assert.equal(app.window[flag], false);
});

test('GA metadata is fixed, advertising consent stays denied, and cookies have limited scope/lifetime', () => {
  const app = browser();
  app.window.location.search = '?email=private@example.com&vip=123&utm_term=private';
  app.window.location.hash = '#private-phone';
  app.document.referrer = 'https://example.com/?token=private-token';
  app.consent({ marketing: true });
  app.google()[0].onload();
  const commands = app.commands();
  assert.deepEqual(commands[0], ['consent', 'default', {
    analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied',
  }]);
  assert.deepEqual(commands.find(command => command[0] === 'consent' && command[1] === 'update'), ['consent', 'update', { analytics_storage: 'granted' }]);
  const config = commands.find(command => command[0] === 'config')[2];
  assert.equal(config.page_location, 'https://trydigishot.com/');
  assert.equal(config.page_referrer, '');
  assert.equal(config.page_title, 'DigiShot');
  assert.equal(config.allow_google_signals, false);
  assert.equal(config.allow_ad_personalization_signals, false);
  assert.equal(config.cookie_domain, 'none');
  assert.equal(config.cookie_flags, 'SameSite=Lax;Secure');
  assert.equal(config.cookie_update, false);
  assert.equal(config.cookie_expires, 15_552_000);
  assert.deepEqual(commands.find(command => command[1] === 'user_data'), ['set', 'user_data', {}]);
  assert.doesNotMatch(JSON.stringify(commands), /private|user_id|user_properties|phone|email/);
});

test('rejection and unanswered visits remove legacy GA cookies without touching essential state', () => {
  const app = browser({ origin: 'https://www.trydigishot.com', cookie: {
    _ga: 'old-id', _ga_MD685Y3XDW: 'old-session', _gid: 'old', _gat: 'old',
    CookieConsent: 'rejected-consent', cf_clearance: 'necessary', digishot_theme: 'dark',
  } });
  app.consent({ statistics: false });
  assert.equal(app.google().length, 0);
  assert.deepEqual([...app.cookies.keys()].sort(), ['CookieConsent', 'cf_clearance', 'digishot_theme']);
  assert.ok(app.deletions.some(value => value.includes('Domain=trydigishot.com')));
  assert.ok(app.deletions.some(value => value.includes('Domain=www.trydigishot.com')));
  assert.ok(app.deletions.some(value => !value.includes('Domain=')));
});

test('withdrawal clears the queue and cookies, disables the runtime, and reloads without a denied ping', () => {
  const app = browser();
  app.consent();
  app.google()[0].onload();
  const gtag = app.window.gtag;
  app.cookies.set('_ga', 'analytics-id');
  app.cookies.set('_ga_MD685Y3XDW', 'analytics-session');
  app.controls.get('cookie-withdraw-btn').emit('click');
  assert.equal(app.window[flag], true);
  assert.equal(app.reloads(), 1);
  assert.equal(app.cookies.has('CookieConsent'), false);
  assert.equal(app.cookies.has('_ga'), false);
  assert.deepEqual(app.commands(), []);
  gtag('event', 'late_event');
  app.window.gtag('event', 'late_event');
  assert.deepEqual(app.commands(), []);
  assert.equal(app.intervals.size, 0);
  assert.equal(app.storageWrites.filter(write => write.key === revocationKey).length, 1);
});

test('withdrawing during the Google download prevents configuration even if its load callback later runs', () => {
  const app = browser();
  app.consent();
  const script = app.google()[0];
  app.consent({ statistics: false });
  script.onload();
  assert.equal(script.removed, true);
  assert.deepEqual(app.commands(), []);
  assert.equal(app.window[flag], true);
  assert.equal(app.reloads(), 1);
});

test('cookie removal/change blocks Google synchronously, before any CMP or cross-tab event', () => {
  for (const change of [cookies => cookies.delete('CookieConsent'), cookies => cookies.set('CookieConsent', 'another-choice')]) {
    const app = browser();
    app.consent();
    app.google()[0].onload();
    change(app.cookies);
    assert.equal(app.window[flag], true);
    app.window.gtag('event', 'must-not-queue');
    assert.equal(app.commands().some(command => command[1] === 'must-not-queue'), false);
    app.tick();
    assert.equal(app.reloads(), 1);
  }
});

test('cross-tab withdrawal stops an active tag without echoing another storage notification', () => {
  const app = browser();
  app.consent();
  app.google()[0].onload();
  app.window.emit('storage', { key: revocationKey });
  assert.equal(app.window[flag], true);
  assert.equal(app.reloads(), 1);
  assert.equal(app.storageWrites.length, 0);
});

test('pagehide blocks late hits and bfcache restores discard the old Google runtime', () => {
  const app = browser();
  app.consent();
  app.google()[0].onload();
  app.window.emit('pagehide');
  assert.equal(app.window[flag], true);
  app.window.emit('pageshow', { persisted: true });
  assert.equal(app.reloads(), 1);
});

test('CMP failure stays closed and the settings control can retry without a page reload', () => {
  const app = browser();
  app.scripts[0].onerror();
  assert.equal(app.window[flag], true);
  assert.equal(app.google().length, 0);
  assert.equal(app.controls.get('cookie-controls-status').dataset.cookieStatus, 'cookieSettingsUnavailable');
  app.controls.get('cookie-settings-btn').emit('click');
  assert.equal(app.scripts.filter(script => script.id === 'Cookiebot').length, 2);
  app.consent();
  assert.equal(app.google().length, 1);
});

test('Google failure queues no measurements and leaves the storefront usable', () => {
  const app = browser();
  app.consent();
  app.google()[0].onerror();
  assert.equal(app.window[flag], true);
  assert.deepEqual(app.commands(), []);
  assert.equal(app.controls.get('cookie-controls-status').dataset.cookieStatus, 'analyticsUnavailable');
  app.controls.get('cookie-settings-btn').emit('click');
  assert.equal(app.renews(), 1);
});

test('blocked cookies fail closed; blocked localStorage does not prevent withdrawal', () => {
  const blockedCookies = browser({ cookieAccess: false });
  blockedCookies.consent();
  assert.equal(blockedCookies.google().length, 0);
  const blockedStorage = browser({ storageAccess: false });
  blockedStorage.consent();
  blockedStorage.google()[0].onload();
  blockedStorage.controls.get('cookie-withdraw-btn').emit('click');
  assert.equal(blockedStorage.window[flag], true);
  assert.equal(blockedStorage.cookies.has('CookieConsent'), false);
});

test('footer settings do not grant consent; withdrawal still works if the CMP API fails', () => {
  const app = browser();
  const cmp = app.consent({ statistics: false });
  app.controls.get('cookie-settings-btn').emit('click');
  assert.equal(app.renews(), 1);
  assert.equal(app.google().length, 0);
  cmp.consent.statistics = true;
  app.window.emit('CookiebotOnAccept');
  app.google()[0].onload();
  cmp.withdraw = () => { throw new Error('CMP failed'); };
  app.controls.get('cookie-withdraw-btn').emit('click');
  assert.equal(app.cookies.has('CookieConsent'), false);
  assert.equal(app.window[flag], true);
  assert.equal(app.reloads(), 1);
});

test('local, preview, HTTP, lookalike hosts and nonstandard ports never request either provider', () => {
  for (const origin of [
    'http://localhost:8787', 'https://dev.trydigishot.com', 'https://preview.workers.dev',
    'http://trydigishot.com', 'https://trydigishot.com.attacker.test', 'https://trydigishot.com:8443',
  ]) {
    const app = browser({ origin });
    app.consent();
    app.window.emit('CookiebotOnAccept');
    assert.equal(app.scripts.length, 0, origin);
    assert.equal(app.window[flag], true);
  }
});

test('markup contains no static Google tag/preconnect and uses an independent consent controller', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script src="analytics\.js" defer data-cookieconsent="ignore"><\/script>/);
  assert.doesNotMatch(html, /(?:src|href)=["']https?:\/\/(?:[^/]+\.)?(?:googletagmanager\.com|google-analytics\.com)/i);
  assert.doesNotMatch(html, /\son(?:load|click|error)\s*=/i);
  assert.match(html, /<button[^>]*id="cookie-settings-btn"/);
  assert.match(html, /<button[^>]*id="cookie-withdraw-btn"/);
  assert.doesNotMatch(html, /id="cookie-consent-banner"/);
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.doesNotMatch(styles, /CybotCookiebotDialog|CookiebotWidget|consent-banner/);
  assert.doesNotMatch(source, /Cookiebot\?\.hide|readSavedConsent|showBanner|submitCustomConsent/);
});

test('preview withdrawal cannot delete cookies inherited from production', () => {
  const app = browser({ origin: 'https://dev.trydigishot.com', cookie: { _ga: 'parent-cookie', CookieConsent: 'parent-choice' } });
  app.controls.get('cookie-withdraw-btn').emit('click');
  assert.equal(app.deletions.length, 0);
  assert.equal(app.google().length, 0);
});
