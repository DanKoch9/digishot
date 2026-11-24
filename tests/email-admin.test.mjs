import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { campaignStats, ADMIN_KEY_STORAGE, ADMIN_KEY_REVOCATION } from '../public/admin/email-model.js';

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

async function browser({ storage = new Map(), persistentStorage = new Map(), fetcher = async () => reply(), storageBlocked = false, hash = '' } = {}) {
    const nodes = new Map();
    const views = [];
    const descendants = node => [node, ...node.children.flatMap(descendants)];
    const document = { hidden: false, activeElement: null, querySelectorAll: selector => {
        if (selector.includes('[data-view]')) return views;
        if (selector === '[data-order-action]') return descendants(document.getElementById('orders')).filter(node => 'orderAction' in node.dataset);
        return [];
    },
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
        reset() { for (const field of this.elements || []) { field.value = ''; field.checked = false; } }
    }
    const events = {};
    const calls = [];
    for (const match of readFileSync(new URL('../public/admin/email.html', import.meta.url), 'utf8').matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
        document.getElementById(match[1]).hidden = /\shidden[\s>]/.test(match[0]);
    }
    for (const view of ['campaigns', 'compose', 'orders', 'cancelled-orders']) {
        const node = new Element(`nav-${view}`); node.dataset.view = view; views.push(node); nodes.set(node.id, node);
    }
    const fields = ['enabled', 'price_cents', 'shipping_cents', 'iban', 'recipient', 'message_template', 'due_days', 'vs_prefix', 'constant_symbol', 'specific_symbol']
        .map(name => { const node = new Element(name); node.name = name; return node; });
    fields.namedItem = name => fields.find(field => field.name === name);
    nodes.get('settings-form').elements = fields;
    const location = { hostname: 'dev.admin.trydigishot.com', hash };
    const context = vm.createContext({ document, location,
        history: { pushState: (_state, _title, value) => { location.hash = value; } },
        window: { addEventListener: (type, handler) => { events[type] = handler; } },
        sessionStorage: {
            getItem: key => { if (storageBlocked) throw new Error('Storage blocked'); return storage.get(key); },
            setItem: (key, value) => { if (storageBlocked) throw new Error('Storage blocked'); storage.set(key, value); },
            removeItem: key => { if (storageBlocked) throw new Error('Storage blocked'); storage.delete(key); },
        },
        localStorage: {
            getItem: key => { if (storageBlocked) throw new Error('Storage blocked'); return persistentStorage.get(key); },
            setItem: (key, value) => { if (storageBlocked) throw new Error('Storage blocked'); persistentStorage.set(key, value); },
            removeItem: key => { if (storageBlocked) throw new Error('Storage blocked'); persistentStorage.delete(key); },
        },
        fetch: async (...args) => { calls.push(args); return fetcher(...args); },
        FormData: class { constructor(form) { this.fields = form.elements; } *[Symbol.iterator]() {
            for (const field of this.fields) if (!field.disabled && field.name !== 'enabled') yield [field.name, field.value];
        } },
        confirm: () => true, AbortController, setTimeout, clearTimeout, Intl, crypto, URLSearchParams,
    });
    const model = new vm.SourceTextModule(readFileSync(new URL('../public/admin/email-model.js', import.meta.url), 'utf8'), { context });
    const shop = new vm.SourceTextModule(readFileSync(new URL('../public/admin/shop.js', import.meta.url), 'utf8'), { context });
    const app = new vm.SourceTextModule(readFileSync(new URL('../public/admin/email.js', import.meta.url), 'utf8'), { context });
    await app.link(specifier => specifier === './shop.js' ? shop : model);
    await app.evaluate();
    await flush();
    return { nodes, storage, persistentStorage, calls, events, location };
}

test('verified key survives refresh in the same tab and never becomes persistent storage', async () => {
    const first = await browser();
    first.nodes.get('token').value = 'saved-test-key';
    first.nodes.get('connect-form').emit('submit');
    await flush();
    assert.equal(first.storage.get(ADMIN_KEY_STORAGE), 'saved-test-key');
    assert.equal(first.persistentStorage.has(ADMIN_KEY_STORAGE), false);
    assert.equal((await browser({ persistentStorage: first.persistentStorage })).calls.length, 0, 'a new tab needs its own connection');
    assert.equal(first.nodes.get('token').value, '', 'key is cleared from the DOM');
    const next = await browser({ storage: first.storage });
    assert.equal(next.calls[0][1].headers.Authorization, 'Bearer saved-test-key');
    assert.equal(next.nodes.get('connection-state').textContent, 'Connected');
    next.nodes.get('wipe-key').emit('click');
    assert.equal(next.storage.has(ADMIN_KEY_STORAGE), false);
    assert.match(next.persistentStorage.get(ADMIN_KEY_REVOCATION), /^[0-9a-f-]{36}$/);
    assert.doesNotMatch(JSON.stringify([...next.persistentStorage]), /saved-test-key/);
    assert.equal(next.nodes.get('connection-state').textContent, 'Offline');
    assert.equal(next.nodes.get('refresh').disabled, true);
    const reloaded = await browser({ storage: next.storage });
    assert.equal(reloaded.calls.length, 0);
});

test('legacy persistent admin credentials are deleted without auto-connecting a new session', async () => {
    const persistentStorage = new Map([[ADMIN_KEY_STORAGE, 'legacy-secret-key']]);
    const app = await browser({ persistentStorage });
    assert.equal(persistentStorage.has(ADMIN_KEY_STORAGE), false);
    assert.equal(app.storage.has(ADMIN_KEY_STORAGE), false);
    assert.equal(app.calls.length, 0);
    assert.equal(app.nodes.get('token').value, '');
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
    saved.events.storage({ key: ADMIN_KEY_REVOCATION, newValue: 'nonsecret-revocation' });
    assert.equal(saved.nodes.get('connection-state').textContent, 'Offline');
    assert.equal(saved.storage.has(ADMIN_KEY_STORAGE), false, 'reload cannot restore a revoked tab credential');
});

test('cross-tab wipe also invalidates a connection that has not finished yet', async () => {
    let resolve;
    const storage = new Map([[ADMIN_KEY_STORAGE, 'pending-key']]);
    const app = await browser({ storage, fetcher: () => new Promise(done => { resolve = done; }) });
    app.events.storage({ key: ADMIN_KEY_REVOCATION, newValue: 'nonsecret-revocation' });
    resolve(reply());
    await flush();
    assert.equal(storage.has(ADMIN_KEY_STORAGE), false);
    assert.equal(app.nodes.get('connection-state').textContent, 'Offline');
});

const settings = { enabled: 1, version: 2, price_cents: 149000, shipping_cents: 9900, iban: 'CZ6508000000192000145399',
    recipient: 'DigiShot', message_template: 'DigiShot {order}', due_days: 7, vs_prefix: '', constant_symbol: '', specific_symbol: '' };
const order = { id: 1, status: 'awaiting_payment', payment: { number: 'DS-0000001', total_cents: 158900 }, created_at: '2026-11-19 12:00:00',
    variant: 'black', name: '<script>customer</script>', email: 'customer@example.com', phone: '+420123456789', street: 'Test 1', postal_code: '11000', city: 'Prague',
    variable_symbol: '0000001', due_date: '2026-11-26', notification_status: 'sent', customer_emails: [{ step: 'awaiting_payment', status: 'failed', error_code: 'E_RECIPIENT_SUPPRESSED' }] };
const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
const shopReply = (path, options) => path.endsWith('/settings') ? json({ settings: options.method === 'PUT' ? { ...JSON.parse(options.body), version: 3 } : settings, environment: 'preview', sending_available: true })
    : path.includes('/orders') ? json({ orders: [order], next_before: null }) : reply();
const textOf = node => [node.textContent || '', ...node.children.map(textOf)].join(' ');

test('dashboard switches between newsletter and orders with one connection and supports history', async () => {
    const app = await browser({ storage: new Map([[ADMIN_KEY_STORAGE, 'shared-key']]), fetcher: shopReply });
    assert.equal(app.calls.length, 1, 'orders load only when their view is opened');
    app.nodes.get('nav-compose').emit('click');
    assert.equal(app.nodes.get('compose-view').hidden, false);
    app.nodes.get('subject').value = 'Unsaved campaign';
    app.nodes.get('nav-orders').emit('click');
    await flush();
    assert.equal(app.location.hash, '#orders');
    assert.equal(app.nodes.get('orders-view').hidden, false);
    assert.equal(app.nodes.get('campaigns-view').hidden, true);
    assert.equal(app.nodes.get('view-label').textContent, 'Orders');
    assert.equal(app.nodes.get('nav-orders')['aria-current'], 'page');
    app.location.hash = '#workspace'; app.events.hashchange();
    assert.equal(app.nodes.get('orders-view').hidden, false, 'skip link keeps the current workspace open');
    assert.match(textOf(app.nodes.get('orders')), /DS-0000001/);
    assert.match(textOf(app.nodes.get('orders')), /<script>customer<\/script>/, 'customer data renders as literal text');
    assert.ok(app.calls.every(([, options]) => options.headers.Authorization === 'Bearer shared-key'));
    assert.ok(app.calls.every(([, options]) => options.redirect === 'error' && options.referrerPolicy === 'no-referrer' && options.cache === 'no-store'));
    app.nodes.get('payment-settings-toggle').emit('click');
    assert.equal(app.nodes.get('payment-settings').hidden, false);
    app.location.hash = '#compose'; app.events.popstate();
    assert.equal(app.nodes.get('compose-view').hidden, false);
    assert.equal(app.nodes.get('subject').value, 'Unsaved campaign');
    app.location.hash = '#campaigns'; app.events.hashchange();
    assert.equal(app.nodes.get('campaigns-view').hidden, false);
    app.nodes.get('wipe-key').emit('click');
    assert.doesNotMatch(textOf(app.nodes.get('orders')), /customer@example/);
    assert.equal(app.nodes.get('orders-refresh').disabled, true);
    assert.equal(app.nodes.get('payment-settings').hidden, true);
});

test('orders deep link auto-connects; settings and status actions use the shared authenticated client', async () => {
    const app = await browser({ hash: '#orders', storage: new Map([[ADMIN_KEY_STORAGE, 'shared-key']]), fetcher: shopReply });
    assert.equal(app.nodes.get('orders-view').hidden, false);
    const form = app.nodes.get('settings-form');
    assert.equal(form.elements.namedItem('price_cents').value, '1490.00');
    form.elements.namedItem('price_cents').value = '1590.50';
    app.nodes.get('orders-refresh').emit('click');
    await flush();
    assert.equal(form.elements.namedItem('price_cents').value, '1590.50', 'refresh keeps unsaved payment settings');
    form.emit('submit', { currentTarget: form });
    await flush();
    const save = app.calls.find(([path, options]) => path.endsWith('/settings') && options.method === 'PUT');
    const body = JSON.parse(save[1].body);
    assert.equal(body.price_cents, 159050);
    assert.equal(body.enabled, 1);
    assert.equal(body.version, 2);
    assert.equal(body.iban, settings.iban);
    const buttons = node => [node, ...node.children.flatMap(buttons)];
    buttons(app.nodes.get('orders')).find(node => node.textContent === 'Mark paid').emit('click');
    await flush();
    const update = app.calls.find(([path]) => path.endsWith('/orders/1/status'));
    assert.deepEqual(JSON.parse(update[1].body), { status: 'paid', previous: 'awaiting_payment' });
    buttons(app.nodes.get('orders')).find(node => node.textContent === 'Retry customer email: awaiting payment').emit('click');
    await flush();
    const retry = app.calls.find(([path]) => path.endsWith('/orders/1/retry-email'));
    assert.deepEqual(JSON.parse(retry[1].body), { confirm: 'RETRY', step: 'awaiting_payment' });
});

test('wiping while orders load prevents late responses from restoring customer data', async () => {
    let resolveOrders;
    const app = await browser({ hash: '#orders', storage: new Map([[ADMIN_KEY_STORAGE, 'shared-key']]), fetcher: (path, options) =>
        path.endsWith('/orders') ? new Promise(resolve => { resolveOrders = resolve; }) : shopReply(path, options) });
    assert.ok(resolveOrders);
    app.nodes.get('wipe-key').emit('click');
    resolveOrders(json({ orders: [order], next_before: null }));
    await flush();
    assert.equal(app.nodes.get('connection-state').textContent, 'Offline');
    assert.doesNotMatch(textOf(app.nodes.get('orders')), /DS-0000001|customer@example/);
    assert.equal(app.nodes.get('save-settings').disabled, true);
});

test('cancelling removes an order from the main view and the sidebar opens cancelled orders', async () => {
    let current = { ...order };
    const app = await browser({ hash: '#orders', storage: new Map([[ADMIN_KEY_STORAGE, 'shared-key']]), fetcher: (path, options) => {
        if (path.endsWith('/status')) {
            current = { ...current, status: JSON.parse(options.body).status };
            return json({ success: true });
        }
        if (path.includes('/orders')) {
            const cancelled = path.includes('status=cancelled');
            return json({ orders: (current.status === 'cancelled') === cancelled ? [current] : [], next_before: null });
        }
        return shopReply(path, options);
    } });
    const buttons = node => [node, ...node.children.flatMap(buttons)];
    buttons(app.nodes.get('orders')).find(node => node.textContent === 'Mark cancelled').emit('click');
    await flush();
    assert.doesNotMatch(textOf(app.nodes.get('orders')), /DS-0000001/);
    assert.equal(app.nodes.get('order-count').textContent, '(0)');
    app.nodes.get('nav-cancelled-orders').emit('click');
    await flush();
    assert.equal(app.location.hash, '#cancelled-orders');
    assert.equal(app.nodes.get('orders-view').hidden, false);
    assert.equal(app.nodes.get('view-label').textContent, 'Orders / Cancelled');
    assert.equal(app.nodes.get('orders-title').textContent, 'Cancelled orders');
    assert.equal(app.nodes.get('nav-cancelled-orders')['aria-current'], 'page');
    assert.equal(app.nodes.get('nav-orders')['aria-current'], undefined);
    assert.match(textOf(app.nodes.get('orders')), /DS-0000001/);
    app.location.hash = '#orders'; app.events.popstate();
    await flush();
    assert.equal(app.nodes.get('orders-title').textContent, 'Orders');
    assert.doesNotMatch(textOf(app.nodes.get('orders')), /DS-0000001/);
});

test('cancelled orders deep links, pagination and refresh keep the selected filter', async () => {
    const app = await browser({ hash: '#cancelled-orders', storage: new Map([[ADMIN_KEY_STORAGE, 'shared-key']]), fetcher: (path, options) =>
        path.includes('/orders') ? json({ orders: [{ ...order, status: 'cancelled' }], next_before: path.includes('before=') ? null : 1 }) : shopReply(path, options) });
    assert.equal(app.nodes.get('orders-view').hidden, false);
    assert.equal(app.nodes.get('older').hidden, false);
    app.nodes.get('older').emit('click');
    await flush();
    assert.ok(app.calls.some(([path]) => path.endsWith('/orders?status=cancelled&before=1')));
    assert.equal(app.nodes.get('older').hidden, true);
    app.nodes.get('orders-refresh').emit('click');
    await flush();
    assert.equal(app.calls.at(-1)[0], '/api/admin/shop/orders?status=cancelled');
    app.nodes.get('nav-orders').emit('click');
    await flush();
    assert.equal(app.calls.at(-1)[0], '/api/admin/shop/orders');
});

test('switching order views during a request discards the previous view response', async () => {
    let resolveActive, resolveCancelled;
    const app = await browser({ hash: '#orders', storage: new Map([[ADMIN_KEY_STORAGE, 'shared-key']]), fetcher: (path, options) =>
        path.endsWith('/orders') ? new Promise(resolve => { resolveActive = resolve; })
            : path.includes('status=cancelled') ? new Promise(resolve => { resolveCancelled = resolve; }) : shopReply(path, options) });
    app.nodes.get('nav-cancelled-orders').emit('click');
    resolveActive(json({ orders: [order], next_before: 1 }));
    await flush();
    assert.doesNotMatch(textOf(app.nodes.get('orders')), /DS-0000001/);
    assert.equal(app.nodes.get('older').hidden, true);
    assert.ok(resolveCancelled);
    resolveCancelled(json({ orders: [], next_before: null }));
    await flush();
    assert.match(textOf(app.nodes.get('orders')), /No cancelled orders/);
    assert.equal(app.nodes.get('order-count').textContent, '(0)');
});
