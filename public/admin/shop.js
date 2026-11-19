import { readAdminKey, saveAdminKey, wipeAdminKey } from './email-model.js';
const byId = id => document.getElementById(id);
let key = readAdminKey(), settings, nextBefore, busy = false;
byId('admin-key').value = key;
function status(text, failure = false) { byId('admin-status').textContent = text; byId('admin-status').hidden = !text; byId('admin-status').className = failure ? 'shop-error' : 'shop-notice'; }
async function api(path, method = 'GET', body) {
  const response = await fetch(`/api/admin/shop/${path}`, { method, cache: 'no-store',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('Your admin session may have expired. Reload the page.');
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Request failed'); return result;
}
async function run(task) {
  if (busy) return; busy = true; document.querySelectorAll('button').forEach(button => button.disabled = true);
  try { await task(); } catch (e) { status(e.message, true); }
  finally { busy = false; document.querySelectorAll('button').forEach(button => button.disabled = false); }
}
function populate(value) {
  settings = value;
  const form = byId('settings-form');
  for (const [name, value] of Object.entries(settings)) {
    const field = form.elements.namedItem(name); if (!field) continue;
    if (name === 'enabled') field.checked = !!value;
    else field.value = name.endsWith('_cents') ? (value / 100).toFixed(2) : value;
  }
}
function line(parent, text) { const p = document.createElement('p'); p.textContent = text; parent.append(p); }
const money = cents => new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK' }).format(cents / 100);
const labels = { awaiting_payment: 'Awaiting payment', paid: 'Paid', shipped: 'Shipped', cancelled: 'Cancelled' };
const emailStatus = value => value === 'sent' ? 'accepted by email provider' : value;
function retryButton(order, step) {
  const button = document.createElement('button'); button.className = 'shop-secondary';
  button.textContent = step ? `Retry customer email: ${labels[step].toLowerCase()}` : 'Retry owner notification';
  button.addEventListener('click', () => {
    if (!confirm('Check provider delivery logs first. Retrying an uncertain email may send a duplicate. Retry?')) return;
    run(async () => { await api(`orders/${order.id}/retry-email`, 'POST', { confirm: 'RETRY', ...(step ? { step } : {}) }); await loadOrders(); status('Email queued for retry.'); });
  });
  return button;
}
function renderOrder(order) {
  const article = document.createElement('article'), heading = document.createElement('h3');
  heading.textContent = `${order.payment.number} · ${labels[order.status]} · ${money(order.payment.total_cents)}`; article.append(heading);
  line(article, `${order.created_at} UTC · ${order.environment} · ${order.variant} · 1 camera`);
  line(article, `${order.name}\n${order.email} · ${order.phone}\n${order.street}\n${order.postal_code} ${order.city}, CZ`);
  if (order.note) line(article, `Delivery note: ${order.note}`);
  line(article, `Variable symbol: ${order.variable_symbol} · Pay by ${order.due_date}`);
  line(article, `Owner email · To: jan.michalek@trydigishot.com · CC: support@trydigishot.com · ${emailStatus(order.notification_status)}${order.notification_error ? ` (${order.notification_error})` : ''}`);
  for (const job of order.customer_emails || []) {
    line(article, `Customer email · ${labels[job.step]} · ${emailStatus(job.status)}${job.error_code ? ` (${job.error_code})` : ''}`);
  }
  const actions = document.createElement('div'); actions.className = 'shop-admin-actions';
  const transitions = { awaiting_payment: ['paid', 'cancelled'], paid: ['shipped', 'cancelled'] };
  for (const value of transitions[order.status] || []) {
    const button = document.createElement('button'); button.className = 'shop-secondary'; button.textContent = `Mark ${labels[value].toLowerCase()}`;
    button.addEventListener('click', () => {
      if (!confirm(`${order.payment.number}: mark ${labels[value].toLowerCase()}?${value === 'paid' ? ' Verify the transfer in your bank first.' : ''}`)) return;
      run(async () => { await api(`orders/${order.id}/status`, 'POST', { status: value, previous: order.status }); await loadOrders(); status('Order updated.'); });
    }); actions.append(button);
  }
  if (['failed', 'uncertain'].includes(order.notification_status)) actions.append(retryButton(order));
  for (const job of order.customer_emails || []) {
    if (job.step === order.status && ['failed', 'uncertain'].includes(job.status)) actions.append(retryButton(order, job.step));
  }
  article.append(actions); return article;
}
async function loadOrders(older = false) {
  const data = await api(`orders${older && nextBefore ? `?before=${nextBefore}` : ''}`);
  if (!older) byId('orders').replaceChildren();
  for (const order of data.orders) byId('orders').append(renderOrder(order));
  if (!older && !data.orders.length) line(byId('orders'), 'No orders yet.');
  nextBefore = data.next_before; byId('older').hidden = !nextBefore;
}
byId('connect-form').addEventListener('submit', event => { event.preventDefault(); run(async () => {
  key = byId('admin-key').value.trim(); const data = await api('settings'); saveAdminKey(key); populate(data.settings);
  byId('environment').textContent = `${data.environment.toUpperCase()} / ${data.environment === 'production' ? 'digishot' : 'digishot-dev'}`;
  byId('sending-status').textContent = data.sending_available ? 'Owner and customer emails are sent automatically when an order is placed or updated. Dev previews process retries on request; use “Process pending emails” when needed. Provider acceptance does not confirm inbox delivery.' : 'Email delivery is disabled or unavailable in this environment. Emails remain queued.';
  byId('admin-content').hidden = false; await loadOrders(); status('Connected.');
}); });
byId('disconnect').addEventListener('click', () => { wipeAdminKey(); key = ''; byId('admin-key').value = ''; byId('admin-content').hidden = true; status('Key removed from this browser.'); });
byId('settings-form').addEventListener('submit', event => { event.preventDefault(); run(async () => {
  const body = Object.fromEntries(new FormData(event.currentTarget)); body.enabled = event.currentTarget.elements.enabled.checked ? 1 : 0;
  for (const name of ['price_cents', 'shipping_cents']) body[name] = Math.round(Number(body[name]) * 100);
  body.due_days = Number(body.due_days); body.version = settings.version;
  const data = await api('settings', 'PUT', body); populate(data.settings); status('Settings saved. Existing orders keep their original payment details.');
}); });
byId('refresh').addEventListener('click', () => run(() => loadOrders()));
byId('older').addEventListener('click', () => run(() => loadOrders(true)));
byId('process-emails').addEventListener('click', () => run(async () => {
  const { emails } = await api('process-emails', 'POST', {});
  status(emails.enabled
    ? `Attempted: ${emails.attempted}. Accepted by provider: ${emails.accepted}. Pending: ${emails.pending}. Sending: ${emails.sending}. Failed: ${emails.failed}. Uncertain: ${emails.uncertain}.`
    : `Email sending is disabled. Pending: ${emails.pending}.`, emails.failed > 0 || emails.uncertain > 0);
  await loadOrders();
}));
