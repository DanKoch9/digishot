import { VARIANTS } from '../product.js';
import { getPreference, setPreference } from '../signup.js';
import { initPreferences } from '../preferences.js';
import { paymentQr } from './qr.js';
import { COPY } from './copy.js';
import { receiptView } from './receipt.js';
import { saveReceiptCredentials, restoreReceiptCredentials, forgetReceiptCredentials } from './receipt-storage.js';
import { createShopCountdown, shopOpeningDelay, shopOpeningMessage } from '../shop-opening.js';

const byId = id => document.getElementById(id);
let lang = getPreference('digishot_lang') === 'en' ? 'en' : 'cz';
let variant = new URLSearchParams(location.search).get('variant') || 'blush';
if (!VARIANTS[variant]) variant = 'blush';
let config, credentials, order, widget, configTimer, token = '', busy = false;
const countdown = createShopCountdown(byId('shop-countdown'), () => lang);
const t = key => COPY[lang][key] || key;
const money = cents => new Intl.NumberFormat(lang === 'en' ? 'en-GB' : 'cs-CZ', { style: 'currency', currency: 'CZK' }).format(cents / 100);
function newCredentials() {
  return { request_id: crypto.randomUUID(), receipt_token: Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('') };
}
function error(message = '') { byId('order-error').textContent = message; byId('order-error').hidden = !message; }
function syncSubmit() {
  byId('order-submit').disabled = busy || !token || !config?.enabled;
  byId('order-submit').textContent = t(busy ? 'submitting' : 'submit');
  byId('order-submit').setAttribute('aria-busy', String(busy));
  byId('order-colours').querySelectorAll('button').forEach(button => { button.disabled = busy; });
}
function selectVariant(value) {
  variant = value;
  const product = VARIANTS[value];
  byId('camera-name').textContent = product.name;
  byId('order-camera').src = `/assets/cameras/480/${product.image}.webp`;
  byId('order-camera').alt = product.name;
  byId('order-colours').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.variant === value)));
}
for (const product of Object.values(VARIANTS)) {
  const button = document.createElement('button');
  button.type = 'button'; button.dataset.variant = product.id; button.style.setProperty('--swatch', product.colorDot);
  button.setAttribute('aria-label', product.name); button.title = product.name;
  button.addEventListener('click', () => selectVariant(product.id)); byId('order-colours').append(button);
}
function translate() {
  document.documentElement.lang = lang === 'en' ? 'en' : 'cs';
  document.title = `DigiShot | ${lang === 'en' ? 'Order' : 'Objednávka'}`;
  document.querySelectorAll('[data-text]').forEach(el => { el.textContent = t(el.dataset.text); });
  if (config) {
    byId('camera-price').textContent = money(config.price_cents);
    byId('shipping-price').textContent = money(config.shipping_cents);
    byId('order-total').textContent = money(config.price_cents + config.shipping_cents);
    if (config.opens_at) error(shopOpeningMessage(config.opens_at, lang));
  }
  countdown.render();
  if (order) showPayment(order, false); syncSubmit();
}
const theme = getPreference('digishot_theme');
if (theme === 'light') document.documentElement.classList.remove('dark');
initPreferences({ onLanguage(value) { lang = value; translate(); }, onCurrency() { setPreference('digishot_currency', 'CZK'); } });
document.querySelectorAll('#site-preferences select')[1]?.remove();
selectVariant(variant); translate();

function showPayment(value, focus = true) {
  byId('order-form').reset();
  order = value; byId('checkout-view').hidden = true; byId('payment-view').hidden = false;
  byId('test-banner').hidden = !value.test; byId('payment-number').textContent = `DIGISHOT / ${value.number}`;
  const view = receiptView(value, lang);
  byId('payment-status').textContent = view.status;
  byId('payment-scan').hidden = !view.payable; byId('payment-qr-panel').hidden = !view.payable;
  byId('payment-view').classList.toggle('payment-complete', !view.payable);
  byId('payment-title').textContent = view.title;
  byId('payment-details').replaceChildren();
  for (const [key, detail] of view.details) {
    if (!detail) continue;
    const row = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd'), text = document.createElement('span');
    dt.textContent = t(key); text.textContent = detail; dd.append(text);
    if (['iban', 'vs', 'total', 'ks', 'ss'].includes(key)) {
      const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = t('copy');
      copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(key === 'total' ? (value.total_cents / 100).toFixed(2) : detail); copy.textContent = t('copied'); } catch { text.setAttribute('tabindex', '0'); text.focus(); } }); dd.append(copy);
    }
    row.append(dt, dd); byId('payment-details').append(row);
  }
  byId('payment-qr').replaceChildren(); byId('download-qr').removeAttribute('href');
  if (view.payable) {
    const qr = paymentQr(value.spayd);
    // Only fixed SVG elements and integer coordinates from the local encoder.
    byId('payment-qr').innerHTML = qr.svg;
    byId('download-qr').href = qr.png;
  }
  byId('payment-total').textContent = money(value.total_cents);
  if (focus) { byId('payment-title').focus(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
}
async function loadConfig() {
  const response = await fetch('/api/shop/config', { cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error(t('unavailable'));
  const wasEnabled = config?.enabled;
  config = await response.json(); countdown.update(config); byId('test-banner').hidden = !config.test;
  byId('order-fields').disabled = !config.enabled;
  error(config.enabled ? '' : config.opens_at ? shopOpeningMessage(config.opens_at, lang) : t('unavailable'));
  translate(); clearTimeout(configTimer);
  const delay = shopOpeningDelay(config);
  if (delay !== null) refreshConfigAfter(delay);
  if (config.enabled && !wasEnabled && config.sitekey) loadVerification();
}
function refreshConfigAfter(delay) {
  clearTimeout(configTimer);
  configTimer = setTimeout(() => { void loadConfig().catch(() => refreshConfigAfter(5000)); }, delay);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && config?.opens_at && !busy) void loadConfig().catch(() => refreshConfigAfter(5000));
});
function resetVerification() {
  token = ''; syncSubmit();
  if (widget !== undefined && window.turnstile) window.turnstile.reset(widget);
}
function renderVerification() {
  byId('verification-status').textContent = t('verifying');
  widget = window.turnstile.render('#order-turnstile', { sitekey: config.sitekey, action: 'camera_order', theme: 'auto',
    callback(value) { token = value; byId('verification-status').textContent = ''; byId('verification-retry').hidden = true; syncSubmit(); },
    'expired-callback'() { token = ''; byId('verification-retry').hidden = false; syncSubmit(); },
    'error-callback'() { token = ''; byId('verification-status').textContent = t('verifyFailed'); byId('verification-retry').hidden = false; syncSubmit(); },
  });
}
function loadVerification() {
  if (window.turnstile) { if (widget === undefined) renderVerification(); else resetVerification(); return; }
  document.getElementById('turnstile-script')?.remove();
  const script = document.createElement('script'); script.id = 'turnstile-script';
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; script.async = true;
  script.referrerPolicy = 'no-referrer';
  script.onload = renderVerification;
  script.onerror = () => { byId('verification-status').textContent = t('verifyFailed'); byId('verification-retry').hidden = false; };
  document.head.append(script);
}
byId('verification-retry').addEventListener('click', loadVerification);
async function refreshOrder() {
  const response = await fetch(`/api/orders/${credentials.request_id}`, { headers: { Authorization: `Bearer ${credentials.receipt_token}` }, cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(t('network'));
  showPayment((await response.json()).order); return true;
}
byId('refresh-order').addEventListener('click', async () => { error(); try { if (!await refreshOrder()) error(t('network')); } catch (e) { error(e.message); } });
byId('new-order').addEventListener('click', () => { forgetReceiptCredentials(); location.href = `/order?variant=${variant}`; });
// Prevent contact details from remaining in hidden forms or a back/forward snapshot.
window.addEventListener('pagehide', () => byId('order-form').reset());
byId('order-form').addEventListener('submit', async event => {
  event.preventDefault(); if (busy || !token || !config?.enabled) return;
  error(); busy = true; syncSubmit(); credentials ||= newCredentials(); saveReceiptCredentials(credentials);
  const fields = Object.fromEntries(new FormData(event.currentTarget));
  try {
    const response = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      body: JSON.stringify({ ...fields, ...credentials, variant, language: lang, version: config.version, accept_terms: fields.accept_terms === 'on', 'cf-turnstile-response': token }) });
    const data = await response.json();
    if (data.code === 'PRICE_CHANGED') { await loadConfig(); throw new Error(t('priceChanged')); }
    if (data.code === 'SHOP_NOT_OPEN') {
      await loadConfig(); throw new Error(config.opens_at ? shopOpeningMessage(config.opens_at, lang) : t('unavailable'));
    }
    if (!response.ok) throw new Error(data.error || t('network')); showPayment(data.order);
  } catch (e) { error(e.message || t('network')); resetVerification(); }
  finally { busy = false; syncSubmit(); }
});
async function init() {
  credentials = restoreReceiptCredentials();
  try {
    if (credentials && await refreshOrder()) return;
    await loadConfig();
  } catch (e) { error(e.message || t('network')); }
}
init();
