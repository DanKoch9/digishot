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
let bankPaymentFile, bankPaymentBusy = false;
let verificationLoading = false, verificationTimer, pendingSubmit = false;
let pendingOrder, confirmingPayment = false;
const countdown = createShopCountdown(byId('shop-countdown'), () => lang);
const t = key => COPY[lang][key] || key;
const money = cents => new Intl.NumberFormat(lang === 'en' ? 'en-GB' : 'cs-CZ', { style: 'currency', currency: 'CZK' }).format(cents / 100);
function bankPaymentBrowserAllowed() {
  const ua = navigator.userAgent || '';
  // Product policy: allow only recognizable Android Chrome and mobile Safari;
  // file-sharing capability is checked separately before displaying the button.
  const chrome = /^Mozilla\/5\.0 \(Linux; Android [^)]+\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\) Chrome\/(\d+)[\d.]* (?:Mobile )?Safari\/[\d.]+$/.exec(ua);
  if (chrome) {
    const brands = navigator.userAgentData?.brands;
    return Number(chrome[1]) >= 76 && (!brands || brands.some(({ brand }) => brand === 'Google Chrome'));
  }
  const appleMobile = /\b(?:iPhone|iPad|iPod)\b/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const safari = /\bVersion\/(\d+)[\d.]* (?:Mobile\/\S+ )?Safari\/[\d.]+$/.exec(ua);
  return appleMobile && !!safari && Number(safari[1]) >= 14;
}
function newCredentials() {
  return { request_id: crypto.randomUUID(), receipt_token: Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('') };
}
function error(message = '') {
  const notice = byId('order-error');
  notice.textContent = message; notice.hidden = !message;
  if (message) notice.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
}
function syncSubmit() {
  byId('order-submit').disabled = busy || !config?.enabled;
  byId('order-submit').textContent = t(busy ? 'submitting' : 'submit');
  byId('order-submit').setAttribute('aria-busy', String(busy));
  byId('order-colours').querySelectorAll('button').forEach(button => { button.disabled = busy; });
}
function syncPaymentConfirmation() {
  const button = byId('confirm-payment');
  const confirmed = !!order && !pendingOrder;
  button.hidden = !order || !receiptView(order, lang).payable;
  button.disabled = confirmingPayment || confirmed;
  button.textContent = t(confirmingPayment ? 'reportingPayment' : confirmed ? 'paymentReported' : 'iPaid');
  button.setAttribute('aria-busy', String(confirmingPayment));
  button.classList.toggle('is-confirmed', confirmed);
  if (confirmed && order.status === 'awaiting_payment') byId('payment-title').textContent = t('paymentReportedTitle');
  byId('payment-confirmation').textContent = confirmed && order.status === 'awaiting_payment' ? t('paymentReportedHint') : '';
  byId('refresh-order').hidden = !!pendingOrder;
  byId('payment-saved').hidden = !!pendingOrder;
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
    if (['iban', 'vs', 'total', 'message', 'ks', 'ss'].includes(key)) {
      const copy = document.createElement('button'); copy.type = 'button'; copy.textContent = t('copy');
      copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(key === 'total' ? (value.total_cents / 100).toFixed(2) : detail); copy.textContent = t('copied'); } catch { text.setAttribute('tabindex', '0'); text.focus(); } }); dd.append(copy);
    }
    row.append(dt, dd); byId('payment-details').append(row);
  }
  byId('payment-qr').replaceChildren(); byId('download-qr').removeAttribute('href');
  bankPaymentFile = null;
  if (byId('bank-payment')) byId('bank-payment').hidden = true;
  if (byId('bank-payment-status')) byId('bank-payment-status').textContent = '';
  if (view.payable) {
    const qr = paymentQr(value.spayd);
    // Only fixed SVG elements and integer coordinates from the local encoder.
    byId('payment-qr').innerHTML = qr.svg;
    byId('download-qr').href = qr.png;
    try {
      if (byId('bank-payment') && bankPaymentBrowserAllowed() && typeof navigator.canShare === 'function' && typeof navigator.share === 'function') {
        // Prepare the file before the click so opening the popup retains user activation.
        const bytes = Uint8Array.from(atob(qr.png.split(',')[1]), char => char.charCodeAt(0));
        const file = new File([bytes], 'digishot-qr-platba.png', { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          bankPaymentFile = file; byId('bank-payment').hidden = false;
        }
      }
    } catch { /* QR and download remain available when file sharing is unavailable. */ }
  }
  byId('payment-total').textContent = money(value.total_cents);
  syncPaymentConfirmation();
  if (focus) { byId('payment-title').focus(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
}
byId('pay-in-bank')?.addEventListener('click', async () => {
  if (!bankPaymentFile || bankPaymentBusy) return;
  if (!receiptView(order, lang).payable) { showPayment(order, false); return; }
  const file = bankPaymentFile, button = byId('pay-in-bank');
  const status = byId('bank-payment-status');
  bankPaymentBusy = true; button.disabled = true; button.setAttribute('aria-busy', 'true');
  status.textContent = '';
  try {
    // Send only the payment QR, without the receipt URL, credentials or contact details.
    await navigator.share({ files: [file] });
    if (file === bankPaymentFile) status.textContent = t('bankPayOpened');
  } catch (e) {
    if (file === bankPaymentFile && e?.name !== 'AbortError') status.textContent = t('bankPayFailed');
  } finally {
    bankPaymentBusy = false; button.disabled = false; button.setAttribute('aria-busy', 'false');
  }
});
byId('confirm-payment').addEventListener('click', async () => {
  if (!pendingOrder || confirmingPayment) return;
  confirmingPayment = true; error(); syncPaymentConfirmation();
  try {
    saveReceiptCredentials(credentials);
    const response = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      body: JSON.stringify({ ...pendingOrder, payment_confirmed: true }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || t('network'));
    pendingOrder = null;
    showPayment(data.order, false);
  } catch (e) { error(e.message || t('network')); }
  finally { confirmingPayment = false; syncPaymentConfirmation(); }
});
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
function verificationFailed() {
  if (pendingSubmit) error(t('verifyFailed'));
  clearTimeout(verificationTimer); verificationLoading = false; pendingSubmit = false; token = '';
  byId('verification-status').textContent = t('verifyFailed');
  byId('verification-retry').hidden = false;
  syncSubmit();
}
function resetVerification() {
  verificationLoading = false; loadVerification();
}
function renderVerification() {
  try {
    widget = window.turnstile.render('#order-turnstile', { sitekey: config.sitekey, action: 'camera_order', theme: 'auto',
      callback(value) {
        clearTimeout(verificationTimer); verificationLoading = false; token = value;
        byId('verification-status').textContent = ''; byId('verification-retry').hidden = true; syncSubmit();
        if (pendingSubmit) { pendingSubmit = false; error(); byId('order-form').requestSubmit(); }
      },
      'expired-callback': verificationFailed,
      'error-callback': verificationFailed,
      'timeout-callback': verificationFailed,
    });
  } catch { verificationFailed(); }
}
function loadVerification() {
  if (verificationLoading) return;
  if (!config?.sitekey) { verificationFailed(); return; }
  verificationLoading = true; token = ''; clearTimeout(verificationTimer); syncSubmit();
  byId('verification-status').textContent = t('verifying'); byId('verification-retry').hidden = true;
  verificationTimer = setTimeout(verificationFailed, 20000);
  if (window.turnstile) {
    try { if (widget === undefined) renderVerification(); else window.turnstile.reset(widget); }
    catch { verificationFailed(); }
    return;
  }
  document.getElementById('turnstile-script')?.remove();
  const script = document.createElement('script'); script.id = 'turnstile-script';
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; script.async = true;
  script.referrerPolicy = 'no-referrer';
  script.onload = renderVerification;
  script.onerror = verificationFailed;
  document.head.append(script);
}
byId('verification-retry').addEventListener('click', resetVerification);
async function refreshOrder() {
  const response = await fetch(`/api/orders/${credentials.request_id}`, { headers: { Authorization: `Bearer ${credentials.receipt_token}` }, cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(t('network'));
  showPayment((await response.json()).order); return true;
}
byId('refresh-order').addEventListener('click', async () => { if (pendingOrder) return; error(); try { if (!await refreshOrder()) error(t('network')); } catch (e) { error(e.message); } });
byId('new-order').addEventListener('click', () => { forgetReceiptCredentials(); location.href = `/order?variant=${variant}`; });
// Prevent contact details from remaining in hidden forms or a back/forward snapshot.
window.addEventListener('pagehide', () => {
  byId('order-form').reset();
  if (pendingOrder) {
    pendingOrder = null; order = null;
    byId('checkout-view').hidden = false; byId('payment-view').hidden = true;
  }
});
// Surface invalid fields beside Order instead of relying on mobile validation popups.
byId('order-form').noValidate = true;
byId('order-form').addEventListener('submit', async event => {
  event.preventDefault(); if (busy || !config?.enabled) return;
  if (!event.currentTarget.checkValidity()) {
    const invalid = event.currentTarget.querySelector('input:invalid, select:invalid, textarea:invalid');
    if (invalid?.name === 'accept_terms') {
      error(t('checkConsent'));
      invalid.focus({ preventScroll: true });
      return;
    }
    const label = invalid?.closest('label')?.querySelector('span')?.textContent;
    error([t('checkFields'), label, invalid?.validationMessage].filter(Boolean).join(' '));
    return;
  }
  if (!token) { pendingSubmit = true; error(t('verifyPending')); loadVerification(); return; }
  error(); busy = true; syncSubmit();
  try {
    credentials ||= newCredentials();
    saveReceiptCredentials(credentials);
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    const payload = { ...fields, ...credentials, variant, language: lang, version: config.version, accept_terms: fields.accept_terms === 'on', 'cf-turnstile-response': token };
    const response = await fetch('/api/orders/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      body: JSON.stringify(payload) });
    const data = await response.json();
    if (data.code === 'PRICE_CHANGED') { await loadConfig(); throw new Error(t('priceChanged')); }
    if (data.code === 'SHOP_NOT_OPEN') {
      await loadConfig(); throw new Error(config.opens_at ? shopOpeningMessage(config.opens_at, lang) : t('unavailable'));
    }
    if (!response.ok) throw new Error(data.error || t('network'));
    pendingOrder = data.payment_draft ? { ...payload, payment_draft: data.payment_draft } : null;
    if (!pendingOrder) saveReceiptCredentials(credentials);
    showPayment(data.order);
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
