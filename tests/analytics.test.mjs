import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/analytics.js', import.meta.url), 'utf8');
const measurementId = 'G-Q3JYTK9CNQ';

function browser({ origin = 'https://trydigishot.com', cookie, cmp, dataLayer } = {}) {
  const scripts = [];
  const window = {
    location: { origin, search: '?email=private@example.com&vip=123&utm_term=private', hash: '#private-phone' },
    Cookiebot: cmp,
    dataLayer,
  };
  const commands = () => JSON.parse(JSON.stringify(Array.from(window.dataLayer || [], command => Array.from(command))));
  const document = {
    title: 'private-email@example.com',
    referrer: 'https://example.com/?token=private-token',
    getElementById: id => scripts.find(script => script.id === id) || null,
    head: { appendChild: script => { script.commandsAtLoad = commands(); scripts.push(script); } },
    createElement: tag => { assert.equal(tag, 'script'); return {}; },
  };
  Object.defineProperty(document, 'cookie', {
    get() {
      if (cookie === undefined) throw new Error('Cookie access blocked');
      return cookie;
    },
    set() { throw new Error('The loader must leave existing cookies alone'); },
  });
  Object.defineProperty(window, 'localStorage', {
    get() { throw new Error('Storage blocked'); },
  });
  const context = vm.createContext({ window, document });
  const run = () => vm.runInContext(source, context);
  run();
  return { window, scripts, commands, run };
}

test('GA4 starts on both production origins without consent events or cookie/storage access', () => {
  for (const origin of ['https://trydigishot.com', 'https://www.trydigishot.com']) {
    const app = browser({ origin });
    assert.equal(app.scripts.length, 1);
    const [script] = app.scripts;
    assert.equal(script.src, `https://www.googletagmanager.com/gtag/js?id=${measurementId}`);
    assert.equal(script.async, true);
    assert.equal(script.referrerPolicy, 'no-referrer');
    const commands = script.commandsAtLoad;
    assert.deepEqual(commands[0], ['consent', 'default', {
      analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied',
    }]);
    assert.equal(commands.filter(command => command[0] === 'config').length, 1);
    const configIndex = commands.findIndex(command => command[0] === 'config');
    assert.ok(commands.findIndex(command => command[0] === 'js') < configIndex);
    assert.equal(commands[configIndex][1], measurementId);
    assert.equal(commands[configIndex][2].send_page_view, true);
  }
});

test('a saved Cookiebot rejection no longer prevents automatic analytics startup', () => {
  const app = browser({
    cookie: 'CookieConsent=rejected-consent',
    cmp: { hasResponse: true, consent: { method: 'explicit', statistics: false } },
  });
  assert.equal(app.scripts.length, 1);
  assert.equal(app.commands().find(command => command[0] === 'config')[1], measurementId);
});

test('repeated initialization preserves queued events without duplicating the script or page view', () => {
  const dataLayer = [['event', 'existing-event']];
  const app = browser({ dataLayer });
  assert.equal(app.window.dataLayer, dataLayer);
  assert.deepEqual(app.commands()[0], ['event', 'existing-event']);
  app.window.gtag('event', 'later-event');
  const commands = app.commands();
  app.run();
  assert.equal(app.scripts.length, 1);
  assert.deepEqual(app.commands(), commands);
  assert.deepEqual(commands.at(-1), ['event', 'later-event']);
});

test('local, preview, HTTP, lookalike hosts and nonstandard ports never request analytics', () => {
  for (const origin of [
    'http://localhost:8787', 'https://dev.trydigishot.com', 'https://preview.workers.dev',
    'http://trydigishot.com', 'https://trydigishot.com.attacker.test', 'https://trydigishot.com:8443',
  ]) {
    const app = browser({ origin });
    assert.equal(app.scripts.length, 0, origin);
    assert.equal(app.window.gtag, undefined, origin);
    assert.equal(app.window.dataLayer, undefined, origin);
  }
});

test('GA metadata stays fixed and existing advertising and cookie restrictions are preserved', () => {
  const app = browser();
  const commands = app.commands();
  const config = commands.find(command => command[0] === 'config')[2];
  assert.equal(config.page_location, 'https://trydigishot.com/');
  assert.equal(config.page_referrer, '');
  assert.equal(config.page_title, 'DigiShot');
  assert.equal(config.ignore_referrer, true);
  assert.equal(config.allow_google_signals, false);
  assert.equal(config.allow_ad_personalization_signals, false);
  assert.equal(config.cookie_domain, 'none');
  assert.equal(config.cookie_path, '/');
  assert.equal(config.cookie_flags, 'SameSite=Lax;Secure');
  assert.equal(config.cookie_update, false);
  assert.equal(config.cookie_expires, 15_552_000);
  assert.deepEqual(commands.find(command => command[1] === 'ads_data_redaction'), ['set', 'ads_data_redaction', true]);
  assert.deepEqual(commands.find(command => command[1] === 'url_passthrough'), ['set', 'url_passthrough', false]);
  assert.deepEqual(commands.find(command => command[1] === 'user_data'), ['set', 'user_data', {}]);
  assert.doesNotMatch(JSON.stringify(commands), /private|user_id|user_properties|phone|email/);
});

test('markup loads analytics independently and has no Cookiebot banner or consent controls', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const translations = readFileSync(new URL('../public/i18n.js', import.meta.url), 'utf8');
  assert.equal((html.match(/<script src="analytics\.js" defer><\/script>/g) || []).length, 1);
  assert.doesNotMatch(html, /\son(?:load|click|error)\s*=/i);
  assert.doesNotMatch(html, /cookiebot|cookieconsent|cookie-(?:consent-banner|settings-btn|withdraw-btn|controls-status)/i);
  assert.doesNotMatch(translations, /cookieSettings|cookieWithdraw|cookie-controls-status|analyticsUnavailable/);
});
