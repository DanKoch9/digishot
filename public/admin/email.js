import { ADMIN_KEY_STORAGE, ADMIN_KEY_REVOCATION, readAdminKey, saveAdminKey, wipeAdminKey, campaignStats } from './email-model.js';
import { createOrders } from './shop.js';

const byId = id => document.getElementById(id);
const number = value => new Intl.NumberFormat().format(value);
const status = (message, tone = 'info') => {
    byId('status').textContent = message;
    byId('status').dataset.tone = tone;
    byId('status').hidden = !message;
};
let key = readAdminKey();
let connected = false;
let busy = false;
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
let ordersRequested = false;
const orders = createOrders({ api: (path, method = 'GET', body) => api(`/${path}`, body, method, '/api/admin/shop'), run, status, focusKey });

function environment(value) {
    const production = value === 'production';
    byId('environment').textContent = production ? 'Production' : value === 'local' ? 'Local development' : 'Development';
    byId('database').textContent = production ? 'digishot' : 'digishot-dev';
}

function updateControls() {
    byId('connect').disabled = busy;
    byId('connect').textContent = connected ? 'Update key' : 'Connect';
    byId('wipe-key').disabled = !key && !readAdminKey();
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
}

async function api(path = '', body, method = body === undefined ? 'GET' : 'POST', base = '/api/admin/emails') {
    const current = generation;
    const controller = new AbortController();
    requestController = controller;
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
        const response = await fetch(`${base}${path}`, {
            method,
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller.signal,
        });
        if (!response.headers.get('Content-Type')?.includes('application/json')) {
            throw new Error('Your access session may have expired. Reload this page to sign in again. Your saved key is retained.');
        }
        const result = await response.json();
        if (current !== generation) throw new Error('Connection changed.');
        if (!response.ok) {
            if (response.status === 401) {
                connected = false;
                clearTimeout(refreshTimer);
                byId('access-details').open = true;
            }
            throw new Error(result.error || 'Request failed');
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
            if (ordersRequested) {
                ordersRequested = false;
                loadOrdersView();
            }
        }
    }
}

function loadOrdersView() {
    if (!['orders', 'cancelled-orders'].includes(activeView) || !connected || orders.loaded) return;
    if (busy) ordersRequested = true;
    else run(orders.refresh);
}

function showView(view, focus = true, navigate = true) {
    activeView = ['campaigns', 'compose', 'orders', 'cancelled-orders'].includes(view) ? view : 'campaigns';
    const workspaceView = activeView === 'cancelled-orders' ? 'orders' : activeView;
    for (const name of ['campaigns', 'compose', 'orders']) byId(`${name}-view`).hidden = name !== workspaceView;
    byId('view-label').textContent = { campaigns: 'Newsletter / Campaigns', compose: 'Newsletter / Compose new', orders: 'Orders', 'cancelled-orders': 'Orders / Cancelled' }[activeView];
    if (workspaceView === 'orders') orders.setView(activeView === 'cancelled-orders');
    else byId('newsletter-menu').open = true;
    document.querySelectorAll('.studio-nav [data-view]').forEach(button => {
        if (button.dataset.view === activeView) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    });
    if (navigate && location.hash !== `#${activeView}`) history.pushState(null, '', `#${activeView}`);
    status('');
    loadOrdersView();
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
    key = '';
    connected = false;
    busy = false;
    sendingAvailable = false;
    testAvailable = false;
    campaignList = [];
    sendingCampaign = undefined;
    snapshot = '';
    ordersRequested = false;
    orders.reset();
    byId('token').value = '';
    byId('access-details').open = true;
    byId('send-dialog').close();
    byId('audience-total').textContent = '—';
    byId('audience').textContent = 'Connect to load database addresses.';
    byId('campaign-count').textContent = '0';
    byId('list-count').textContent = '';
    byId('last-sync').textContent = 'Not connected';
    byId('campaigns').replaceChildren(emptyState('Your campaigns, at a glance', 'Connect with your admin key to see progress and delivery outcomes.'));
    updateControls();
}

async function connect() {
    const current = generation;
    const candidate = byId('token').value.trim() || key;
    if (!candidate) return focusKey();
    const previousKey = key;
    if (candidate !== key) orders.reset();
    key = candidate;
    status('Connecting to your workspace…');
    try {
        await refresh();
        if (current !== generation) return;
        const saved = saveAdminKey(key);
        byId('token').value = '';
        byId('access-details').open = false;
        status(saved ? 'Connected. Your key is saved for this tab’s session.' : 'Connected in memory. Tab storage is unavailable, so the key could not be saved.', saved ? 'success' : 'info');
    } catch (error) {
        if (current === generation) key = previousKey;
        throw error;
    }
    if (['orders', 'cancelled-orders'].includes(activeView)) await orders.refresh();
}

byId('connect-form').addEventListener('submit', event => { event.preventDefault(); run(connect); });
byId('refresh').addEventListener('click', () => run(async () => { await refresh(); status('Campaigns updated.', 'success'); }));
byId('focus-key').addEventListener('click', focusKey);
byId('wipe-key').addEventListener('click', () => {
    const cleared = wipeAdminKey();
    disconnect();
    status(cleared ? 'Key wiped. Open admin tabs are disconnected.' : 'Disconnected. Browser storage could not be updated. Clear this site’s browser data to remove any saved keys.', cleared ? 'success' : 'error');
});
window.addEventListener('storage', event => {
    if ((event.key === ADMIN_KEY_STORAGE || event.key === ADMIN_KEY_REVOCATION || event.key === null) && (key || connected || busy)) {
        wipeAdminKey(false);
        disconnect();
        status('An admin session was cleared in another tab. Connect again to continue.');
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
if (key) run(connect);
