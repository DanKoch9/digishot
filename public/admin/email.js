import { ADMIN_KEY_STORAGE, ADMIN_KEY_REVOCATION, wipeAdminKey, campaignStats } from './email-model.js';
import { createCodes, createOrders, createShipping, createStock } from './shop.js';

const byId = id => document.getElementById(id);
const number = value => new Intl.NumberFormat().format(value);
const status = (message, tone = 'info') => {
    byId('status').textContent = message;
    byId('status').dataset.tone = tone;
    byId('status').hidden = !message;
};
wipeAdminKey(false);
let connected = false;
let busy = false;
let signingOut = false;
let sendingAvailable = false;
let testAvailable = false;
let pendingDraft;
let campaignList = [];
let generation = 0;
let refreshTimer;
let requestController;
let sendingCampaign;
let snapshot = '';
let activeView = 'campaigns';
let shopViewRequested = false;
const orderViews = {
    orders: '',
    'awaiting-payment-orders': 'awaiting_payment',
    'claimed-payment-orders': 'claimed_payment',
    'paid-orders': 'paid',
    'exported-orders': 'exported',
    'cancelled-orders': 'cancelled',
};
const shopApi = (path, method = 'GET', body) => api(`/${path}`, body, method, '/api/admin/shop');
const orders = createOrders({ api: shopApi, run, status, focusKey });
const shipping = createShipping({ api: shopApi, run, status, invalidateOrders: orders.invalidate });
const stock = createStock({ api: shopApi, run, status });
const codes = createCodes({ api: shopApi, run, status });

function environment(value) {
    const production = value === 'production';
    byId('environment').textContent = production ? 'Production' : value === 'local' ? 'Local development' : 'Development';
    byId('database').textContent = production ? 'digishot' : 'digishot-dev';
}

function updateControls() {
    byId('connect').disabled = busy || connected || signingOut;
    byId('connect').textContent = connected ? 'Signed in' : 'Sign in';
    byId('wipe-key').disabled = signingOut || (busy && !connected);
    byId('refresh').disabled = !connected || busy;
    byId('refresh').setAttribute('aria-busy', String(busy && connected));
    byId('test').disabled = !connected || busy || !testAvailable;
    byId('test').title = testAvailable ? '' : 'Email sending is unavailable in this environment.';
    byId('prepare').disabled = !connected || busy;
    byId('confirm-send').disabled = busy || !connected || !sendingAvailable;
    document.querySelectorAll('[data-campaign-action]').forEach(button => {
        button.disabled = busy || !connected || (button.dataset.campaignAction === 'send' && (!sendingAvailable || Number(button.dataset.eligible) === 0));
    });
    byId('connection-state').textContent = connected ? 'Connected' : 'Offline';
    byId('connection-state').toggleAttribute('data-connected', connected);
    orders.updateControls({ connected, busy });
    shipping.updateControls({ connected, busy });
    stock.updateControls({ connected, busy });
    codes.updateControls({ connected, busy });
}

async function api(path = '', body, method = body === undefined ? 'GET' : 'POST', base = '/api/admin/emails') {
    const current = generation;
    const controller = new AbortController();
    requestController = controller;
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
        const response = await fetch(`${base}${path}`, {
            method,
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal,
        });
        if (current !== generation) throw new Error('Connection changed.');
        if (response.ok && path === '/shipping/export' && response.headers.get('Content-Type')?.startsWith('text/csv')) {
            const file = await response.blob();
            if (current !== generation) throw new Error('Connection changed.');
            return file;
        }
        if (!response.headers.get('Content-Type')?.includes('application/json')) {
            disconnect();
            const error = new Error('Your access session may have expired. Reload this page to sign in again.');
            status(error.message, 'error');
            throw error;
        }
        const result = await response.json();
        if (current !== generation) throw new Error('Connection changed.');
        if (!response.ok) {
            if (response.status === 401) {
                disconnect();
                status(result.error || 'Sign in to continue.', 'error');
            }
            const error = new Error(result.error || 'Request failed');
            error.status = response.status;
            throw error;
        }
        return result;
    } catch (error) {
        if (error.name === 'AbortError') throw new Error('Request stopped. Refresh the current view before retrying.');
        throw error;
    } finally {
        clearTimeout(timeout);
        if (requestController === controller) requestController = undefined;
    }
}

function message() {
    const content = Object.fromEntries(['subject', 'html', 'text'].map(id => [id, byId(id).value]));
    if (Object.values(content).some(value => !value.trim())) throw new Error('Fill in the subject, HTML and plain text first.');
    if (/[\r\n]/.test(content.subject)) throw new Error('Keep the subject on one line.');
    return content;
}

async function run(task) {
    if (busy) return;
    const current = generation;
    busy = true;
    updateControls();
    try { await task(); }
    catch (error) { if (current === generation) status(error.message, 'error'); }
    finally {
        if (current === generation) {
            busy = false;
            updateControls();
            scheduleRefresh();
            if (shopViewRequested) {
                shopViewRequested = false;
                loadShopView();
            }
        }
    }
}

function loadShopView() {
    if (!connected) return;
    const task = activeView === 'stock' ? stock.refresh
        : activeView === 'codes' ? codes.refresh
        : activeView === 'shipping' ? shipping.refresh
        : Object.hasOwn(orderViews, activeView) && !orders.loaded ? orders.refresh : null;
    if (!task) return;
    if (busy) shopViewRequested = true;
    else run(task);
}

function showView(view, focus = true, navigate = true) {
    const isOrderView = Object.hasOwn(orderViews, view);
    activeView = isOrderView || ['compose', 'stock', 'shipping', 'codes'].includes(view) ? view : 'campaigns';
    const workspaceView = isOrderView ? 'orders' : activeView;
    for (const name of ['campaigns', 'compose', 'orders', 'stock', 'shipping', 'codes']) byId(`${name}-view`).hidden = name !== workspaceView;
    if (isOrderView) byId('view-label').textContent = orders.setView(orderViews[activeView]);
    else if (activeView === 'stock') byId('view-label').textContent = 'Stock';
    else if (activeView === 'codes') byId('view-label').textContent = 'Codes';
    else if (activeView === 'shipping') byId('view-label').textContent = 'Shipping';
    else {
        byId('view-label').textContent = activeView === 'compose' ? 'Newsletter / Compose new' : 'Newsletter / Campaigns';
        byId('newsletter-menu').open = true;
    }
    document.querySelectorAll('.studio-nav [data-view]').forEach(button => {
        if (button.dataset.view === activeView) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    });
    if (navigate && location.hash !== `#${activeView}`) history.pushState(null, '', `#${activeView}`);
    status('');
    loadShopView();
    if (focus) {
        const target = activeView === 'compose' ? byId('subject') : byId(`${workspaceView}-title`);
        if (activeView !== 'compose') target.tabIndex = -1;
        target.focus({ preventScroll: true });
        byId('workspace').scrollIntoView({ behavior: 'instant', block: 'start' });
    }
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function emptyState(title, description, compose = false) {
    const empty = element('div', 'studio-empty');
    const icon = element('span', 'studio-empty-icon', '↗');
    icon.setAttribute('aria-hidden', 'true');
    empty.append(icon, element('h3', '', title), element('p', '', description));
    const button = element('button', 'studio-button studio-secondary', compose ? 'Create your first campaign' : 'Connect to your workspace');
    button.type = 'button';
    button.addEventListener('click', () => compose ? showView('compose') : focusKey());
    empty.append(button);
    return empty;
}

function renderCampaign(campaign) {
    const stats = campaignStats(campaign);
    const article = element('article', 'studio-campaign');
    const titleId = `campaign-${campaign.id}`;
    article.setAttribute('aria-labelledby', titleId);
    const top = element('div', 'studio-campaign-top');
    const title = element('div');
    const heading = element('h3', '', campaign.subject);
    heading.id = titleId;
    const date = new Date(campaign.created_at?.replace(' ', 'T') + (campaign.created_at?.includes('Z') ? '' : 'Z'));
    title.append(heading, element('p', 'studio-campaign-date', Number.isNaN(date.getTime()) ? 'Campaign' : `Created ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)}`));
    const labels = { preparing: 'Preparing', ready: 'Ready to send', sending: 'Sending', submitted: 'Completed', uncertain: 'Review outcomes' };
    const badge = element('span', 'studio-badge', labels[campaign.status] || campaign.status);
    badge.dataset.status = campaign.status;
    top.append(title, badge);
    const metrics = element('dl', 'studio-metrics');
    const values = [
        ['Processed', 'processed', stats.processed], ['Succeeded', 'succeeded', stats.sent],
        ['Failed', 'failed', stats.failed], ['Unknown', 'unknown', stats.uncertain],
        ['Success rate', 'rate', stats.successRate],
    ];
    for (const [label, kind, value] of values) {
        const metric = element('div', 'studio-metric');
        metric.dataset.kind = kind;
        const dd = element('dd', '', value === null ? '—' : number(value) + (kind === 'rate' ? '%' : ''));
        if (!value) dd.dataset.zero = '';
        if (kind === 'processed') dd.append(element('small', '', ` / ${number(stats.total)}`));
        if (kind === 'rate') metric.title = 'Succeeded ÷ (succeeded + failed + unknown). Pending recipients and skipped opt-outs are excluded.';
        if (kind === 'unknown') metric.title = 'The provider outcome could not be confirmed. These recipients are not automatically retried.';
        metric.append(element('dt', '', label), dd);
        metrics.append(metric);
    }
    const progress = element('div', 'studio-progress');
    progress.setAttribute('role', 'progressbar');
    progress.setAttribute('aria-label', 'Recipients processed');
    progress.setAttribute('aria-valuemin', '0');
    progress.setAttribute('aria-valuemax', String(stats.total || 1));
    progress.setAttribute('aria-valuenow', String(stats.processed));
    progress.setAttribute('aria-valuetext', `${stats.processed} of ${stats.total} processed`);
    for (const kind of ['sent', 'failed', 'uncertain', 'deliverySkipped']) {
        const segment = element('span');
        segment.dataset.kind = kind;
        segment.style.width = `${stats.total ? stats[kind] / stats.total * 100 : 0}%`;
        progress.append(segment);
    }
    const bottom = element('div', 'studio-campaign-bottom');
    const meta = element('div', 'studio-campaign-meta');
    const isDraft = ['preparing', 'ready'].includes(campaign.status);
    meta.append(element('span', '', isDraft ? `${number(campaign.eligible || 0)} subscribed · ${number(campaign.skipped || 0)} opted out` : `${number(stats.pending)} pending · ${number(stats.deliverySkipped)} skipped`));
    meta.append(element('span', '', 'Rate excludes pending & skipped'));
    bottom.append(meta);
    if (isDraft) {
        const button = element('button', 'studio-button studio-secondary', campaign.status === 'preparing' ? 'Resume preparation →' : 'Review & send ↗');
        button.type = 'button';
        button.id = `action-${campaign.id}`;
        button.dataset.campaignAction = campaign.status === 'preparing' ? 'prepare' : 'send';
        button.dataset.eligible = String(campaign.eligible);
        if (!sendingAvailable && campaign.status === 'ready') {
            button.textContent = 'Preview only';
            button.title = 'Bulk sending is only available in production.';
        }
        button.addEventListener('click', () => {
            if (campaign.status === 'preparing') return run(() => prepare(campaign.id));
            sendingCampaign = campaign;
            byId('send-subject').textContent = campaign.subject;
            byId('send-recipients').textContent = number(campaign.eligible);
            byId('send-dialog').returnValue = '';
            byId('send-dialog').showModal();
        });
        bottom.append(button);
    }
    article.append(top, metrics, progress, bottom);
    if (stats.uncertain) article.append(element('p', 'studio-campaign-warning', 'Unknown outcomes are not retried automatically. Check provider logs before sending a replacement.'));
    return article;
}

async function refresh() {
    const current = generation;
    const result = await api();
    if (current !== generation) return;
    connected = true;
    campaignList = result.campaigns;
    sendingAvailable = result.sendingAvailable;
    testAvailable = result.testAvailable;
    environment(result.environment);
    byId('audience-total').textContent = number(result.audience.total);
    byId('audience').textContent = 'Addresses in this environment’s database.';
    byId('campaign-count').textContent = String(campaignList.length);
    byId('list-count').textContent = `(${campaignList.length})`;
    byId('last-sync').textContent = `Updated ${new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date())}`;
    // Preserve keyboard focus and avoid replaying animation on unchanged polls.
    const next = JSON.stringify(campaignList);
    if (snapshot !== next) {
        const focused = document.activeElement?.id;
        byId('campaigns').replaceChildren(...(campaignList.length ? campaignList.map(renderCampaign) : [emptyState('No campaigns yet', 'Start with a draft. You can preview and test it before sending.', true)]));
        if (focused?.startsWith('action-')) byId(focused)?.focus({ preventScroll: true });
        snapshot = next;
    }
    updateControls();
}

function scheduleRefresh() {
    clearTimeout(refreshTimer);
    if (connected && campaignList.some(c => c.status === 'sending')) {
        refreshTimer = setTimeout(() => {
            if (!document.hidden && !busy) run(refresh);
            else scheduleRefresh();
        }, 15_000);
    }
}

async function prepare(id) {
    status('Preparing the campaign audience…');
    await api(`/${id}/prepare`, {});
    await refresh();
    showView('campaigns');
    status('Campaign prepared. Review the subject and recipient count before sending.', 'success');
}

function focusKey() {
    byId('access-details').open = true;
    byId('token').focus();
}

function disconnect() {
    generation++;
    requestController?.abort();
    clearTimeout(refreshTimer);
    connected = false;
    busy = false;
    sendingAvailable = false;
    testAvailable = false;
    campaignList = [];
    sendingCampaign = undefined;
    snapshot = '';
    shopViewRequested = false;
    orders.reset();
    shipping.reset();
    stock.reset();
    codes.reset();
    byId('token').value = '';
    byId('access-details').open = true;
    byId('send-dialog').close();
    byId('audience-total').textContent = '—';
    byId('audience').textContent = 'Connect to load database addresses.';
    byId('campaign-count').textContent = '0';
    byId('list-count').textContent = '';
    byId('last-sync').textContent = 'Not connected';
    byId('campaigns').replaceChildren(emptyState('Your campaigns, at a glance', 'Sign in with your password to see progress and delivery outcomes.'));
    updateControls();
}

async function connect() {
    const current = generation;
    let password = byId('token').value;
    byId('token').value = '';
    if (!password) return focusKey();
    status('Signing in…');
    try {
        await api('/login', { password }, 'POST', '/api/admin/auth');
    } finally { password = ''; }
    if (current !== generation) return;
    await refresh();
    if (current !== generation) return;
    byId('access-details').open = false;
    status('Signed in. Your session lasts up to 8 hours.', 'success');
    loadShopView();
}

async function restoreSession() {
    try { await api('/session', undefined, 'GET', '/api/admin/auth'); }
    catch (error) {
        if (error.status !== 401) throw error;
        status('Enter your workspace password to continue.');
        return;
    }
    await refresh();
    byId('access-details').open = false;
    loadShopView();
}

byId('connect-form').addEventListener('submit', event => { event.preventDefault(); run(connect); });
byId('refresh').addEventListener('click', () => run(async () => { await refresh(); status('Campaigns updated.', 'success'); }));
byId('focus-key').addEventListener('click', focusKey);
byId('wipe-key').addEventListener('click', async () => {
    if (signingOut || (busy && !connected)) return;
    disconnect();
    signingOut = true;
    updateControls();
    try {
        await api('/logout', {}, 'POST', '/api/admin/auth');
        wipeAdminKey();
        status('Signed out of this workspace.', 'success');
    } catch {
        status('Sign-out could not be confirmed. Retry Sign out to revoke your session.', 'error');
    } finally {
        signingOut = false;
        updateControls();
    }
});
window.addEventListener('storage', event => {
    if ((event.key === ADMIN_KEY_STORAGE || event.key === ADMIN_KEY_REVOCATION || event.key === null)) {
        wipeAdminKey(false);
        disconnect();
        status('Signed out in another tab. Sign in to continue.');
    }
});
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => showView(button.dataset.view)));
window.addEventListener('popstate', () => {
    if (location.hash !== '#workspace') showView(location.hash.slice(1), true, false);
});
window.addEventListener('hashchange', () => {
    if (location.hash !== '#workspace' && location.hash.slice(1) !== activeView) showView(location.hash.slice(1), false, false);
});
byId('subject').addEventListener('input', () => { byId('subject-count').textContent = `${byId('subject').value.length} / 200`; });
byId('preview-button').addEventListener('click', () => {
    byId('preview').srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'">${byId('html').value}`;
});
byId('test').addEventListener('click', () => run(async () => {
    const content = message();
    const address = byId('test-address');
    if (!address.value.trim() || !address.checkValidity()) { address.focus(); throw new Error('Enter one valid test email address.'); }
    status('Submitting test email…');
    await api('/test', { ...content, to: address.value.trim() });
    status('Test submitted. Check your inbox.', 'success');
}));
byId('compose-form').addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
        const content = message();
        const fingerprint = JSON.stringify(content);
        if (pendingDraft?.fingerprint !== fingerprint) pendingDraft = { id: crypto.randomUUID(), fingerprint };
        status('Saving campaign…');
        const { id } = await api('', { ...content, id: pendingDraft.id });
        pendingDraft = undefined;
        await prepare(id);
    });
});
byId('send-dialog').addEventListener('close', () => {
    const campaign = sendingCampaign;
    sendingCampaign = undefined;
    if (byId('send-dialog').returnValue !== 'send' || !campaign || !connected || !sendingAvailable) return;
    run(async () => {
        status('Queueing campaign…');
        await api(`/${campaign.id}/send`, { confirm: 'SEND' });
        await refresh();
        status('Campaign queued. Up to 10 recipients are processed per minute. You can close this tab.', 'success');
    });
});

environment(location.hostname === 'admin.trydigishot.com' ? 'production' : ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? 'local' : 'preview');
showView(location.hash.slice(1), false, false);
updateControls();
run(restoreSession);
