import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { campaignStats, ADMIN_KEY_STORAGE } from '../public/admin/email-model.js';

test('campaign metrics count processed outcomes and keep pending / opt-outs out of the success rate', () => {
    assert.deepEqual(campaignStats({ total: 10, sent: 3, failed: 1, uncertain: 2, deliverySkipped: 1 }), {
        total: 10, sent: 3, failed: 1, uncertain: 2, deliverySkipped: 1, processed: 7, pending: 3, successRate: 50,
    });
    assert.equal(campaignStats({ total: 100 }).successRate, null);
    assert.equal(campaignStats({ total: 1, deliverySkipped: 1 }).successRate, null);
    assert.equal(campaignStats({ total: 3, sent: 1, failed: 2 }).successRate, 33.3);
    assert.equal(campaignStats({ total: 3, sent: 3 }).successRate, 100);
    assert.equal(campaignStats({ total: 0 }).pending, 0);
});

const flush = () => new Promise(resolve => setImmediate(resolve));
const reply = (code = 200) => new Response(JSON.stringify(code === 200 ? {
    campaigns: [], audience: { total: 12 }, sendingAvailable: false, testAvailable: false, environment: 'preview',
} : { error: 'Unauthorized' }), { status: code, headers: { 'Content-Type': 'application/json' } });

async function browser({ storage = new Map(), fetcher = async () => reply(), storageBlocked = false, hash = '' } = {}) {
    const nodes = new Map();
    const views = [];
    const document = { hidden: false, activeElement: null, querySelectorAll: selector => selector.includes('[data-view]') ? views : [],
        createElement: tag => new Element(tag), getElementById: id => {
            if (!nodes.has(id)) nodes.set(id, new Element(id));
            return nodes.get(id);
        } };
    class Element {
        constructor(id) { this.id = id; this.value = ''; this.dataset = {}; this.events = {}; this.children = []; this.style = {}; }
        addEventListener(type, handler) { (this.events[type] ||= []).push(handler); }
        emit(type, event = {}) { for (const handler of this.events[type] || []) handler({ preventDefault() {}, ...event }); }
        setAttribute(name, value) { this[name] = value; }
        removeAttribute(name) { delete this[name]; }
        toggleAttribute(name, value) { if (value) this[name] = ''; else delete this[name]; }
        append(...children) { this.children.push(...children); }
        replaceChildren(...children) { this.children = children; }
        close() { this.open = false; }
        focus() { document.activeElement = this; }
        scrollIntoView() {}
    }
    const events = {};
    const calls = [];
    for (const match of readFileSync(new URL('../public/admin/email.html', import.meta.url), 'utf8').matchAll(/id="([^"]+)"/g)) document.getElementById(match[1]);
    for (const view of ['campaigns', 'compose']) {
        const node = new Element(`nav-${view}`); node.dataset.view = view; views.push(node); nodes.set(node.id, node);
    }
    const location = { hostname: 'dev.admin.trydigishot.com', hash };
    const context = vm.createContext({ document, location,
        history: { pushState: (_state, _title, value) => { location.hash = value; } },
        window: { addEventListener: (type, handler) => { events[type] = handler; } },
        localStorage: {
            getItem: key => { if (storageBlocked) throw new Error('Storage blocked'); return storage.get(key); },
            setItem: (key, value) => { if (storageBlocked) throw new Error('Storage blocked'); storage.set(key, value); },
            removeItem: key => { if (storageBlocked) throw new Error('Storage blocked'); storage.delete(key); },
        },
        fetch: async (...args) => { calls.push(args); return fetcher(...args); },
        AbortController, setTimeout, clearTimeout, Intl, crypto,
    });
    const model = new vm.SourceTextModule(readFileSync(new URL('../public/admin/email-model.js', import.meta.url), 'utf8'), { context });
    const app = new vm.SourceTextModule(readFileSync(new URL('../public/admin/email.js', import.meta.url), 'utf8'), { context });
    await app.link(() => model);
    await app.evaluate();
    await flush();
    return { nodes, storage, calls, events, location };
}

test('verified key survives a fresh page, auto-connects, and is removed only by Wipe key', async () => {
    const first = await browser();
    first.nodes.get('token').value = 'saved-test-key';
    first.nodes.get('connect-form').emit('submit');
    await flush();
    assert.equal(first.storage.get(ADMIN_KEY_STORAGE), 'saved-test-key');
    assert.equal(first.nodes.get('token').value, '', 'key is cleared from the DOM');
    const next = await browser({ storage: first.storage });
    assert.equal(next.calls[0][1].headers.Authorization, 'Bearer saved-test-key');
    assert.equal(next.nodes.get('connection-state').textContent, 'Connected');
    next.nodes.get('wipe-key').emit('click');
    assert.equal(next.storage.has(ADMIN_KEY_STORAGE), false);
    assert.equal(next.nodes.get('connection-state').textContent, 'Offline');
    assert.equal(next.nodes.get('refresh').disabled, true);
    const reloaded = await browser({ storage: next.storage });
    assert.equal(reloaded.calls.length, 0);
});

test('rejected and unavailable connections retain the stored key, without overwriting it with a bad candidate', async () => {
    const storage = new Map([[ADMIN_KEY_STORAGE, 'retained-key']]);
    const app = await browser({ storage, fetcher: async () => reply(401) });
    assert.equal(storage.get(ADMIN_KEY_STORAGE), 'retained-key');
    app.nodes.get('token').value = 'wrong-key';
    app.nodes.get('connect-form').emit('submit');
    await flush();
    assert.equal(storage.get(ADMIN_KEY_STORAGE), 'retained-key');
    assert.equal(app.nodes.get('access-details').open, true);
    const offline = await browser({ storage, fetcher: async () => { throw new Error('Offline'); } });
    assert.equal(storage.get(ADMIN_KEY_STORAGE), 'retained-key');
    assert.equal(offline.nodes.get('status').dataset.tone, 'error');
});

test('wiping during an in-flight connection prevents its late response from restoring the key or dashboard', async () => {
    let resolve;
    const app = await browser({ storage: new Map([[ADMIN_KEY_STORAGE, 'pending-key']]), fetcher: () => new Promise(done => { resolve = done; }) });
    app.nodes.get('wipe-key').emit('click');
    resolve(reply());
    await flush();
    assert.equal(app.storage.has(ADMIN_KEY_STORAGE), false);
    assert.equal(app.nodes.get('connection-state').textContent, 'Offline');
    assert.equal(app.nodes.get('audience-total').textContent, '—');
    assert.match(app.nodes.get('status').textContent, /Key wiped/);
});

test('storage failure allows a tab connection and wiping in another tab disconnects this one', async () => {
    const blocked = await browser({ storageBlocked: true });
    blocked.nodes.get('token').value = 'memory-key';
    blocked.nodes.get('connect-form').emit('submit');
    await flush();
    assert.equal(blocked.nodes.get('connection-state').textContent, 'Connected');
    assert.match(blocked.nodes.get('status').textContent, /could not be saved/);
    const saved = await browser({ storage: new Map([[ADMIN_KEY_STORAGE, 'cross-tab-key']]) });
    saved.events.storage({ key: ADMIN_KEY_STORAGE, newValue: null });
    assert.equal(saved.nodes.get('connection-state').textContent, 'Offline');
});

test('cross-tab wipe also invalidates a connection that has not finished yet', async () => {
    let resolve;
    const storage = new Map([[ADMIN_KEY_STORAGE, 'pending-key']]);
    const app = await browser({ storage, fetcher: () => new Promise(done => { resolve = done; }) });
    storage.delete(ADMIN_KEY_STORAGE);
    app.events.storage({ key: ADMIN_KEY_STORAGE, newValue: null });
    resolve(reply());
    await flush();
    assert.equal(storage.has(ADMIN_KEY_STORAGE), false);
    assert.equal(app.nodes.get('connection-state').textContent, 'Offline');
});


test('newsletter navigation preserves existing campaigns, saved credentials and the compose draft', async () => {
    const storage = new Map([[ADMIN_KEY_STORAGE, 'existing-key']]);
    const campaign = { id: 'existing-campaign', subject: 'Our current campaign', status: 'submitted',
        created_at: '2026-11-19 12:00:00', total: 12, sent: 10, failed: 1, uncertain: 1 };
    const app = await browser({ storage, fetcher: async () => new Response(JSON.stringify({
        campaigns: [campaign], audience: { total: 12 }, sendingAvailable: true, testAvailable: true, environment: 'production',
    }), { headers: { 'Content-Type': 'application/json' } }) });
    const article = app.nodes.get('campaigns').children[0];
    const text = node => [node.textContent || '', ...node.children.map(text)].join(' ');
    assert.match(text(article), /Our current campaign/);
    app.nodes.get('nav-compose').emit('click');
    assert.equal(app.location.hash, '#compose');
    assert.equal(app.nodes.get('compose-view').hidden, false);
    assert.equal(app.nodes.get('nav-compose')['aria-current'], 'page');
    app.nodes.get('subject').value = 'Unsaved newsletter';
    app.nodes.get('newsletter-menu').open = false;
    app.nodes.get('nav-campaigns').emit('click');
    assert.equal(app.nodes.get('campaigns').children[0], article, 'navigation keeps the existing campaign display');
    assert.equal(app.nodes.get('newsletter-menu').open, true);
    app.location.hash = '#compose'; app.events.popstate();
    assert.equal(app.nodes.get('compose-view').hidden, false);
    assert.equal(app.nodes.get('subject').value, 'Unsaved newsletter');
    app.location.hash = '#workspace'; app.events.hashchange();
    assert.equal(app.nodes.get('compose-view').hidden, false, 'the skip link preserves the selected view');
    app.location.hash = '#campaigns'; app.events.hashchange();
    assert.equal(app.nodes.get('campaigns-view').hidden, false);
    assert.equal(storage.get(ADMIN_KEY_STORAGE), 'existing-key');
    assert.ok(app.calls.every(([path, options]) => path === '/api/admin/emails' && options.method === 'GET'));
});

test('admin-only release supports newsletter deep links and leaves Orders unavailable', async () => {
    const compose = await browser({ hash: '#compose' });
    assert.equal(compose.nodes.get('compose-view').hidden, false);
    const orders = await browser({ hash: '#orders', storage: new Map([[ADMIN_KEY_STORAGE, 'existing-key']]) });
    assert.equal(orders.nodes.get('campaigns-view').hidden, false);
    assert.equal(orders.nodes.get('view-label').textContent, 'Newsletter / Campaigns');
    assert.ok(orders.calls.every(([path]) => path === '/api/admin/emails'));
    const html = readFileSync(new URL('../public/admin/email.html', import.meta.url), 'utf8');
    assert.match(html, /<button id="orders-unavailable"[^>]* disabled>/);
    assert.doesNotMatch(html, /id="orders-view"|\/admin\/shop/);
});
