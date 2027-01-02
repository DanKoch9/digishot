import { stockLabel, VARIANTS } from '../product.js';
import { getPreference, initPreferences } from '../preferences.js';
import { paymentQr } from './qr.js';
import { COPY } from './copy.js';
import { receiptView } from './receipt.js';
import { saveReceiptCredentials, restoreReceiptCredentials, forgetReceiptCredentials } from './receipt-storage.js';
import { createShopCountdown, shopOpeningDelay, shopOpeningMessage } from '../shop-opening.js';

const byId = id => document.getElementById(id);
const isReturn = /^\/return\/?$/.test(location.pathname);
let lang = getPreference('digishot_lang') === 'en' ? 'en' : 'cz';
let variant = new URLSearchParams(location.search).get('variant') || 'blush';
if (!VARIANTS[variant]) variant = 'blush';
let config, credentials, order, widget, configTimer, token = '', busy = false;
let discount, checkingCode = false, discountMessage = '';
const discountInput = byId('discount-code');
let bankPaymentFile, bankPaymentBusy = false;
let verificationLoading = false, verificationTimer, pendingSubmit = false;
let confirmingPayment = false;
let stripeScript, stripeForm, stripeLoading = false;
let packetaScript, packetaLoading = false, selectedPacketaPoint = null, packetaStatusKey = '';
const stripeLoadTimeout = 20000;
const packetaLoadTimeout = 15000;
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
function rateLimitMessage(response) {
  const seconds = Number(response.headers.get('Retry-After'));
  let when = t('later');
  if (Number.isSafeInteger(seconds) && seconds > 0) {
    const time = new Intl.RelativeTimeFormat(lang === 'en' ? 'en' : 'cs');
    when = seconds < 60 ? time.format(seconds, 'second') : time.format(Math.ceil(seconds / 60), 'minute');
  }
  return t('tooManyAttempts').replace('{when}', when);
}
function checkoutTotal() {
  return config.price_cents + config.shipping_cents - (discount?.discount_cents ?? 0);
}
function syncSubmit() {
  const quantity = config?.stock?.[variant];
  byId('order-submit').disabled = busy || checkingCode || !config?.enabled || quantity === 0;
  byId('discount-apply').disabled = busy || checkingCode || !config?.enabled;
  discountInput.hidden = byId('discount-label').hidden = Boolean(discount);
  discountInput.disabled = discountInput.hidden || byId('discount-apply').disabled;
  byId('discount-apply').textContent = t(checkingCode ? 'checkingCode' : discount ? 'removeCode' : 'applyCode');
  byId('discount-message').hidden = !discountMessage;
  byId('discount-message').textContent = t(discountMessage);
  byId('discount-row').hidden = !discount;
  if (discount) byId('discount-amount').textContent = money(-discount.discount_cents);
  if (config) byId('order-total').textContent = money(checkoutTotal());
  byId('order-submit-label').textContent = t(busy ? 'submitting' : 'submit');
  byId('order-submit-note').hidden = busy;
  byId('order-submit').setAttribute('aria-busy', String(busy));
  byId('order-colours').querySelectorAll('button').forEach(button => { button.disabled = busy; });
  syncPacketaUi();
  const stock = byId('order-stock');
  const text = quantity === 0 ? t('outOfStock') : stockLabel(quantity, lang);
  stock.hidden = !config?.enabled || !text;
  byId('order-delivery').hidden = !config?.enabled || !(quantity > 0);
  if (stock.textContent !== text) stock.textContent = text;
}
function packetaEnabled() {
  return Boolean(config?.packeta_api_key);
}
function normalizePacketaPoint(point) {
  if (!point || typeof point !== 'object') return null;
  const country = byId('order-country').value;
  if (point.country && String(point.country).trim().toUpperCase() !== country) return null;
  const id = String(point.id ?? '').trim();
  const name = String(point.name ?? point.place ?? point.formatedValue ?? '').trim().slice(0, 200);
  const street = String(point.street ?? point.nameStreet ?? point.address?.street ?? point.place ?? name).trim().slice(0, 160);
  const city = String(point.city ?? point.address?.city ?? '').trim().slice(0, 100);
  const rawZip = String(point.zip ?? point.address?.zip ?? '').replace(/\s+/g, '');
  const postal_code = /^\d{5}$/.test(rawZip) ? `${rawZip.slice(0, 3)} ${rawZip.slice(3)}` : '';
  if (!/^\d{1,12}$/.test(id) || name.length < 2 || street.length < 2 || city.length < 2 || !postal_code) return null;
  return { id, name, street, city, postal_code, country };
}
function setPacketaStatus(key = '') {
  packetaStatusKey = key;
  const status = byId('packeta-status');
  if (!status) return;
  status.textContent = key ? t(key) : '';
  status.hidden = !key;
}
function syncPacketaUi() {
  const enabled = packetaEnabled();
  const picker = byId('packeta-picker');
  const manual = byId('manual-shipping');
  if (picker) picker.hidden = !enabled;
  if (manual) manual.hidden = enabled;
  for (const id of ['order-street', 'order-city', 'order-postal']) {
    const input = byId(id);
    if (input) input.required = !enabled;
  }
  const selected = byId('packeta-selected');
  if (selected) selected.hidden = !enabled || !selectedPacketaPoint;
  if (selectedPacketaPoint) {
    const nameEl = byId('packeta-selected-name');
    const addrEl = byId('packeta-selected-address');
    if (nameEl) nameEl.textContent = selectedPacketaPoint.name;
    if (addrEl) addrEl.textContent = `${selectedPacketaPoint.street}, ${selectedPacketaPoint.postal_code} ${selectedPacketaPoint.city}`;
  }
  const pickBtn = byId('packeta-pick');
  if (pickBtn) {
    pickBtn.textContent = t(selectedPacketaPoint ? 'packetaChange' : 'packetaPick');
    pickBtn.disabled = busy || packetaLoading || !config?.enabled;
    pickBtn.setAttribute('aria-busy', String(packetaLoading));
  }
  setPacketaStatus(packetaStatusKey);
}
function applyPacketaPoint(point) {
  selectedPacketaPoint = point;
  if (byId('packeta-point-id')) byId('packeta-point-id').value = point ? point.id : '';
  if (byId('packeta-point-name')) byId('packeta-point-name').value = point ? point.name : '';
  if (byId('order-street')) byId('order-street').value = point ? point.street : '';
  if (byId('order-city')) byId('order-city').value = point ? point.city : '';
  if (byId('order-postal')) byId('order-postal').value = point ? point.postal_code : '';
  syncPacketaUi();
}
function loadPacketa() {
  if (window.Packeta?.Widget?.pick) return Promise.resolve(window.Packeta.Widget);
  return packetaScript ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://widget.packeta.com/v6/www/js/library.js'; script.async = true;
    script.referrerPolicy = 'no-referrer';
    const timer = setTimeout(fail, packetaLoadTimeout);
    function fail() {
      clearTimeout(timer);
      script.remove();
      reject(new Error());
    }
    script.onerror = fail;
    script.onload = () => {
      if (!window.Packeta?.Widget?.pick) { fail(); return; }
      clearTimeout(timer);
      resolve(window.Packeta.Widget);
    };
    document.head.append(script);
  }).catch(err => {
    packetaScript = undefined;
    throw err;
  });
}
function syncPaymentConfirmation() {
  const button = byId('confirm-payment');
  button.hidden = !order || !receiptView(order, lang).payable;
  button.disabled = confirmingPayment;
  button.textContent = t(confirmingPayment ? 'reportingPayment' : 'iPaid');
  button.setAttribute('aria-busy', String(confirmingPayment));
  byId('refresh-order').disabled = confirmingPayment;
}
function selectVariant(value) {
  variant = value;
  const product = VARIANTS[value];
  byId('camera-name').textContent = product.name;
  byId('order-camera').src = `/assets/cameras/480/${product.image}.webp`;
  byId('order-camera').alt = product.name;
  byId('order-colours').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.variant === value)));
  syncSubmit();
}
for (const product of Object.values(VARIANTS)) {
  const button = document.createElement('button');
  button.type = 'button'; button.dataset.variant = product.id; button.style.setProperty('--swatch', product.colorDot);
  button.setAttribute('aria-label', product.name); button.title = product.name;
  button.addEventListener('click', () => selectVariant(product.id)); byId('order-colours').append(button);
}
function translate() {
  const cod = byId('order-cod');
  const card = byId('order-card');
  const qr = byId('order-qr');
  byId('online-options').hidden = card.disabled = !config?.stripe_checkout_enabled;
  byId('qr-option').hidden = qr.disabled = !config?.qr_enabled;
  cod.type = !card.disabled || config?.cod_only ? 'radio' : 'checkbox';
  byId('cod-option').hidden = cod.disabled = !config?.cod_enabled;
  if (cod.disabled) cod.checked = false;
  if (config?.cod_only) cod.checked = true;
  if (qr.disabled) qr.checked = false;
  card.checked = !card.disabled && !qr.checked && !cod.checked;
  document.documentElement.lang = lang === 'en' ? 'en' : 'cs';
  document.title = `DigiShot | ${lang === 'en' ? 'Order' : 'Objednávka'}`;
  document.querySelectorAll('[data-text]').forEach(el => {
    let key = el.dataset.text;
    if (cod.checked && key === 'paymentNote') key = 'codNote';
    if (cod.checked && key === 'intro') key = 'codIntro';
    if (cod.checked && key === 'summaryNote') key = 'codSummary';
    if (config?.stripe_checkout_enabled && card.checked && key === 'paymentNote') key = 'stripeNote';
    if (config?.stripe_checkout_enabled && card.checked && key === 'intro') key = 'stripeIntro';
    if (packetaEnabled() && key === 'deliveryInfo') key = 'packetaDeliveryInfo';
    el.textContent = key === 'paymentNote' && !config?.enabled ? '' : t(key);
  });
  if (config) {
    byId('camera-price').textContent = money(config.price_cents);
    byId('shipping-price').textContent = money(config.shipping_cents);
    if (config.opens_at) error(shopOpeningMessage(config.opens_at, lang));
  }
  countdown.render();
  if (order) showPayment(order, false); syncSubmit();
}
const theme = getPreference('digishot_theme');
if (theme === 'light') document.documentElement.classList.remove('dark');
initPreferences({ onLanguage(value) { lang = value; translate(); } });
for (const id of ['order-card', 'order-qr', 'order-cod']) byId(id).addEventListener('change', translate);

discountInput.addEventListener('input', () => {
  if (!discountMessage) return;
  discountMessage = '';
  syncSubmit();
});
byId('discount-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || checkingCode || !config?.enabled) return;
  discountMessage = '';
  if (discount) {
    discount = undefined;
    discountInput.value = '';
    syncSubmit();
    discountInput.focus();
    return;
  }
  checkingCode = true;
  syncSubmit();
  try {
    const response = await fetch('/api/shop/discount', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ discount_code: discountInput.value, version: config.version }),
    });
    if (response.status === 429) {
      discountMessage = rateLimitMessage(response);
      return;
    }
    const data = await response.json();
    if (response.ok) {
      discount = data;
      discountInput.value = data.code;
    } else if (data.code === 'PRICE_CHANGED' || data.code === 'SHOP_NOT_OPEN') {
      await loadConfig();
      if (config.enabled) discountMessage = 'priceChanged';
    } else discountMessage = data.code === 'INVALID_DISCOUNT' ? 'invalidCode' : 'network';
  } catch { discountMessage = 'network'; }
  finally { checkingCode = false; syncSubmit(); }
});
selectVariant(variant); translate();

function showPayment(value, focus = true) {
  byId('order-form').reset();
  applyPacketaPoint(null); setPacketaStatus('');
  order = value; byId('checkout-view').hidden = true; byId('payment-view').hidden = false;
  const stripe = value.payment_method === 'stripe';
  const stripeUnpaid = stripe && value.status === 'awaiting_payment';
  const stripeExpired = stripeUnpaid && value.expires_at && value.expires_at <= Date.now() / 1000;
  const cardPayment = stripeUnpaid && !isReturn && !stripeExpired;
  byId('test-banner').hidden = !value.test;
  byId('test-banner').textContent = t(stripe ? 'stripeTest' : 'test');
  byId('payment-number').textContent = `DIGISHOT / ${value.number}`;
  const view = receiptView(value, lang);
  byId('payment-number').hidden = cardPayment;
  byId('payment-status').hidden = cardPayment;
  byId('payment-status').textContent = stripeExpired ? t('stripeExpired') : stripeUnpaid && isReturn ? t('stripePending') : view.status;
  byId('resume-payment').hidden = !(stripeUnpaid && isReturn && !stripeExpired);
  byId('card-payment').hidden = !cardPayment;
  byId('card-security').hidden = !cardPayment || !value.test;
  if (cardPayment) {
    const product = VARIANTS[value.variant];
    const camera = byId('card-payment-camera');
    camera.hidden = !product;
    if (product) camera.src = `/assets/cameras/480/${product.image}.webp`;
    byId('card-payment-product').textContent = product?.name || '';
    byId('card-payment-total').textContent = money(value.total_cents);
  } else {
    byId('checkout-form').hidden = true;
    stripeForm?.destroy(); stripeForm = undefined;
  }
  byId('payment-scan').hidden = !view.payable; byId('payment-qr-panel').hidden = !view.payable;
  byId('payment-view').classList.toggle('payment-complete', !view.payable && !cardPayment);
  byId('payment-view').classList.toggle('card-payment', cardPayment);
  byId('payment-title').textContent = cardPayment ? t('stripeCardTitle') : view.title;
  byId('payment-details').hidden = cardPayment;
  byId('payment-details').replaceChildren();
  for (const [key, detail] of cardPayment ? [] : view.details) {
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
  if (!order || !receiptView(order, lang).payable || confirmingPayment) return;
  confirmingPayment = true; error(); syncPaymentConfirmation();
  try {
    const response = await fetch(`/api/orders/${credentials.request_id}/claim-payment`, { method: 'POST',
      headers: { Authorization: `Bearer ${credentials.receipt_token}` },
      cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (response.status === 429) throw new Error(rateLimitMessage(response));
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || t('network'));
    showPayment(data.order);
  } catch (e) { error(e.message || t('network')); }
  finally { confirmingPayment = false; syncPaymentConfirmation(); }
});
async function fetchConfig(signal) {
  const response = await fetch('/api/shop/config', { cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal });
  if (!response.ok) throw new Error(t('unavailable'));
  return response.json();
}
async function loadConfig() {
  const wasEnabled = config?.enabled;
  config = await fetchConfig(); countdown.update(config); byId('test-banner').hidden = !config.test;
  discount = undefined;
  if (config.enabled && config.stripe_checkout_enabled) void loadStripe().catch(() => {});
  if (config.enabled && config.packeta_api_key) void loadPacketa().catch(() => {});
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
function loadStripe() {
  if (window.Stripe) return Promise.resolve(window.Stripe);
  return stripeScript ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://js.stripe.com/endive/stripe.js'; script.async = true;
    script.referrerPolicy = document.querySelector?.('meta[name="referrer"]')?.content === 'strict-origin' ? 'strict-origin' : 'no-referrer';
    const timer = setTimeout(fail, stripeLoadTimeout);
    function fail() {
      clearTimeout(timer);
      script.remove();
      reject(new Error());
    }
    script.onerror = fail;
    script.onload = () => {
      if (!window.Stripe) { fail(); return; }
      clearTimeout(timer);
      resolve(window.Stripe);
    };
    document.head.append(script);
  }).catch(error => {
    stripeScript = undefined;
    throw error;
  });
}
function setCardPaymentStatus(key) {
  const status = byId('card-payment-status');
  status.dataset.text = key;
  status.textContent = key ? t(key) : '';
  status.hidden = !key;
  byId('retry-payment-form').hidden = key !== 'stripeInitFailed';
}
async function fetchStripeSession(signal) {
  const response = await fetch('/api/create-checkout-session', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credentials.receipt_token}` },
    body: JSON.stringify({ order_id: credentials.request_id }), cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal });
  const data = await response.json();
  if (response.status === 409 && ['PAYMENT_PENDING', 'PAYMENT_EXPIRED'].includes(data.code)) {
    if (!byId('card-payment').hidden) location.assign('/return');
    return null;
  }
  if (!response.ok || !data.client_secret) throw new Error();
  return data.client_secret;
}
async function mountStripeForm() {
  const payment = byId('card-payment');
  const container = byId('checkout-form');
  if (payment.hidden || stripeForm || stripeLoading) return;
  stripeLoading = true;
  setCardPaymentStatus('stripeLoading');
  const controller = new AbortController();
  const { signal } = controller;
  const timedOut = new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const timer = setTimeout(() => controller.abort(), stripeLoadTimeout);
  try {
    const [shop, Stripe, clientSecret] = await Promise.race([timedOut, Promise.all([
      config || fetchConfig(signal), loadStripe(), fetchStripeSession(signal),
    ])]);
    if (payment.hidden || !clientSecret) return;
    signal.throwIfAborted();
    if (!/^pk_(test|live)_/.test(shop.stripe_publishable_key ?? '')) throw new Error();
    const dark = document.documentElement.classList.contains('dark');
    const stripe = Stripe(shop.stripe_publishable_key, { locale: lang === 'cz' ? 'cs' : 'en' });
    const checkout = stripe.initCheckoutFormSdk({
      clientSecret, loader: 'always',
      appearance: { theme: dark ? 'night' : 'stripe', inputs: 'spaced', variables: {
        colorPrimary: dark ? '#a2b997' : '#42633b', colorBackground: dark ? '#121713' : '#ffffff',
        colorText: dark ? '#f8fafc' : '#0f172a', spacingUnit: '5px', borderRadius: '10px', fontSizeBase: '16px',
      } },
    });
    const form = checkout.createForm({
      layout: 'expanded',
      expressCheckout: { paymentMethods: { applePay: 'always', googlePay: 'always' } },
    });
    stripeForm = form;
    const actionsReady = checkout.loadActions().then(result => {
      if (result.type === 'error') throw new Error();
      return result.actions;
    });
    let confirming = false;
    form.on('confirm', async event => {
      if (confirming || form !== stripeForm) return;
      confirming = true; error();
      try {
        const actions = await actionsReady;
        const payment = await actions.confirm({ formConfirmEvent: event });
        if (payment.type === 'error') error([t('stripeConfirmFailed'), payment.error.message].filter(Boolean).join(' '));
        else location.assign('/return');
      } catch { error(t('stripeConfirmFailed')); }
      finally { confirming = false; }
    });
    const formReady = new Promise((resolve, reject) => {
      form.on('ready', resolve);
      form.on('loaderror', () => reject(new Error()));
      container.hidden = false;
      form.mount('#checkout-form');
      setCardPaymentStatus('');
    });
    await Promise.race([timedOut, Promise.all([formReady, actionsReady])]);
  } catch {
    stripeForm?.destroy(); stripeForm = undefined;
    container.hidden = true;
    if (!payment.hidden) setCardPaymentStatus('stripeInitFailed');
  } finally {
    clearTimeout(timer);
    controller.abort();
    stripeLoading = false;
  }
}
byId('retry-payment-form').addEventListener('click', () => {
  byId('payment-title').focus();
  return mountStripeForm();
});
async function refreshOrder(focus = true) {
  const previous = order;
  const response = await fetch(`/api/orders/${credentials.request_id}`, { headers: { Authorization: `Bearer ${credentials.receipt_token}` }, cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(10000) });
  if (response.status === 404) return false;
  if (!response.ok) {
    const failure = new Error(t('network'));
    failure.retryAfter = Number(response.headers?.get('Retry-After')) * 1000;
    throw failure;
  }
  const data = await response.json();
  if (order === previous) {
    showPayment(data.order, focus);
    await mountStripeForm();
  }
  return true;
}
async function pollReturn(attempt = 0) {
  let delay = Math.min(5000 * 2 ** attempt, 30000);
  try {
    if (!credentials || !await refreshOrder(!order)) { error(t('missingReceipt')); return; }
    error();
    if (order.payment_method !== 'stripe' || order.status !== 'awaiting_payment') return;
  } catch (failure) {
    error(t('network'));
    delay = Math.max(delay, failure.retryAfter || 0);
  }
  if (attempt < 5 && delay <= 60000) setTimeout(() => {
    if (!order || order.status === 'awaiting_payment') return pollReturn(attempt + 1);
  }, delay);
  else error(t('stripeRefresh'));
}
byId('refresh-order').addEventListener('click', async () => { if (confirmingPayment) return; error(); try { if (!await refreshOrder()) error(t('network')); } catch (e) { error(e.message); } });
byId('new-order').addEventListener('click', () => { forgetReceiptCredentials(); location.href = `/order?variant=${variant}`; });
byId('order-country').addEventListener('change', () => {
  if (packetaEnabled()) {
    applyPacketaPoint(null);
    setPacketaStatus('');
  }
});
byId('packeta-pick')?.addEventListener('click', async () => {
  if (busy || packetaLoading || !config?.enabled || !config?.packeta_api_key) return;
  packetaLoading = true; setPacketaStatus('packetaLoading'); syncPacketaUi();
  try {
    const widgetApi = await loadPacketa();
    packetaLoading = false; setPacketaStatus(''); syncPacketaUi();
    const country = byId('order-country').value.toLowerCase();
    widgetApi.pick(config.packeta_api_key, point => {
      if (!point || country !== byId('order-country').value.toLowerCase()) return;
      const normalized = normalizePacketaPoint(point);
      if (!normalized) { setPacketaStatus('packetaInvalid'); return; }
      setPacketaStatus(''); error();
      applyPacketaPoint(normalized);
    }, {
      language: lang === 'en' ? 'en' : 'cs',
      country,
      vendors: [
        { country, group: 'zbox' },
        { country },
      ],
    });
  } catch {
    packetaLoading = false; setPacketaStatus('packetaLoadFailed'); syncPacketaUi();
  }
});
// Prevent contact details from remaining in hidden forms or a back/forward snapshot.
window.addEventListener('pagehide', () => { byId('order-form').reset(); applyPacketaPoint(null); setPacketaStatus(''); });
// Surface invalid fields beside Order instead of relying on mobile validation popups.
byId('order-form').noValidate = true;
byId('order-form').addEventListener('submit', async event => {
  event.preventDefault(); if (busy || checkingCode || !config?.enabled || config.stock?.[variant] === 0) return;
  if (!discount && discountInput.value?.trim()) {
    discountMessage = 'pendingCode';
    syncSubmit();
    discountInput.focus();
    return;
  }
  if (!event.currentTarget.checkValidity()) {
    const invalid = event.currentTarget.querySelector('input:invalid, select:invalid, textarea:invalid');
    if (invalid?.name === 'accept_terms') {
      if (packetaEnabled() && !selectedPacketaPoint) {
        error(t('packetaRequired'));
        byId('packeta-pick')?.focus({ preventScroll: true });
        return;
      }
      error(t('checkConsent'));
      invalid.focus({ preventScroll: true });
      return;
    }
    const label = invalid?.closest('label')?.querySelector('span')?.textContent;
    error([t('checkFields'), label, invalid?.validationMessage].filter(Boolean).join(' '));
    return;
  }
  if (packetaEnabled() && selectedPacketaPoint?.country !== byId('order-country').value) {
    error(t('packetaRequired'));
    byId('packeta-pick')?.focus({ preventScroll: true });
    return;
  }
  if (!token) { pendingSubmit = true; error(t('verifyPending')); loadVerification(); return; }
  error(); busy = true; syncSubmit();
  try {
    credentials ||= newCredentials();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (!saveReceiptCredentials(credentials) && config.stripe_checkout_enabled && (!fields.payment_method || fields.payment_method === 'stripe')) throw new Error(t('receiptStorageFailed'));
    const delivery = selectedPacketaPoint ? {
      street: selectedPacketaPoint.street,
      city: selectedPacketaPoint.city,
      postal_code: selectedPacketaPoint.postal_code,
      country: selectedPacketaPoint.country,
      packeta_point_id: selectedPacketaPoint.id,
      packeta_point_name: selectedPacketaPoint.name,
    } : {};
    const payload = { ...fields, ...delivery, ...credentials, variant, language: lang, version: config.version, accept_terms: fields.accept_terms === 'on', 'cf-turnstile-response': token };
    if (discount) {
      payload.discount_code = discount.code;
      payload.expected_total_cents = checkoutTotal();
    }
    const response = await fetch('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      body: JSON.stringify(payload) });
    if (response.status === 429) throw new Error(rateLimitMessage(response));
    const data = await response.json();
    if (data.code === 'INVALID_DISCOUNT') {
      discount = undefined;
      discountMessage = 'invalidCode';
      byId('discount-form').scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      resetVerification();
      return;
    }
    if (data.code === 'PRICE_CHANGED') { await loadConfig(); throw new Error(t('priceChanged')); }
    if (data.code === 'SHOP_NOT_OPEN') {
      await loadConfig(); throw new Error(config.opens_at ? shopOpeningMessage(config.opens_at, lang) : t('unavailable'));
    }
    if (data.code === 'OUT_OF_STOCK') {
      config.stock = { ...config.stock, [variant]: 0 };
      syncSubmit();
      byId('order-stock').scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      resetVerification();
      return;
    }
    if (!response.ok) throw new Error(data.error || t('network'));
    showPayment(data.order);
    await mountStripeForm();
  } catch (e) { error(e.message || t('network')); resetVerification(); }
  finally { busy = false; syncSubmit(); }
});
async function init() {
  credentials = restoreReceiptCredentials();
  if (isReturn) {
    byId('checkout-view').hidden = true;
    await pollReturn();
    return;
  }
  try {
    if (credentials && await refreshOrder()) return;
    await loadConfig();
  } catch (e) { error(e.message || t('network')); }
}
init();
