import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { campaignStats, ADMIN_KEY_STORAGE, ADMIN_KEY_REVOCATION } from '../public/admin/email-model.js';
import { VARIANTS } from '../public/product.js';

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

async function browser({ storage = new Map(), persistentStorage = new Map(), fetcher = async () => reply(), storageBlocked = false, hash = '', session = { authenticated: false }, authFetcher } = {}) {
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
        click() { this.emit('click'); }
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
    for (const view of ['campaigns', 'compose', 'orders', 'awaiting-payment-orders', 'claimed-payment-orders', 'paid-orders', 'exported-orders', 'cancelled-orders', 'shipping', 'stock', 'codes']) {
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
        fetch: async (...args) => {
            calls.push(args);
            const [path, options] = args;
            if (path.startsWith('/api/admin/auth/')) {
                if (authFetcher) return authFetcher(...args);
                if (path.endsWith('/session')) return reply(session.authenticated ? 200 : 401);
                if (path.endsWith('/login')) {
                    if (JSON.parse(options.body).password === 'wrong-password') return reply(401);
                    session.authenticated = true;
                }
                if (path.endsWith('/logout')) session.authenticated = false;
                return reply();
            }
            return fetcher(...args);
        },
        FormData: class { constructor(form) { this.fields = form.elements; } *[Symbol.iterator]() {
            for (const field of this.fields) if (!field.disabled && field.name !== 'enabled') yield [field.name, field.value];
        } },
        confirm: () => true, AbortController, setTimeout, clearTimeout, Intl, crypto, URLSearchParams, URL,
    });
    const model = new vm.SourceTextModule(readFileSync(new URL('../public/admin/email-model.js', import.meta.url), 'utf8'), { context });
    const shop = new vm.SourceTextModule(readFileSync(new URL('../public/admin/shop.js', import.meta.url), 'utf8'), { context });
    const product = new vm.SyntheticModule(['VARIANTS'], function () { this.setExport('VARIANTS', VARIANTS); }, { context });
    const app = new vm.SourceTextModule(readFileSync(new URL('../public/admin/email.js', import.meta.url), 'utf8'), { context });
    await app.link(specifier => ({ './shop.js': shop, './email-model.js': model, '../product.js': product }[specifier]));
    await app.evaluate();
    await flush();
    return { nodes, storage, persistentStorage, calls, events, location };
}

test('password login uses cookies and never stores a password or bearer credential', async () => {
    const session = { authenticated: false };
    const app = await browser({ session });
    app.nodes.get('token').value = ' password with spaces ';
    app.nodes.get('connect-form').emit('submit');
    assert.equal(app.nodes.get('token').value, '', 'clear password before waiting for the network');
    await flush();
    assert.equal(app.nodes.get('connection-state').textContent, 'Connected');
    assert.deepEqual(JSON.parse(app.calls.find(([path]) => path.endsWith('/login'))[1].body), { password: ' password with spaces ' });
    assert.equal(app.storage.size, 0);
    assert.equal(app.persistentStorage.has(ADMIN_KEY_STORAGE), false);
    assert.ok(app.calls.every(([, options]) => options.credentials === 'same-origin' && !options.headers.Authorization));
    const refreshed = await browser({ session });
    assert.equal(refreshed.nodes.get('connection-state').textContent, 'Connected');
    assert.equal(refreshed.calls.some(([path]) => path.endsWith('/login')), false);
    refreshed.nodes.get('wipe-key').emit('click');
    await flush();
    assert.equal(session.authenticated, false);
    assert.equal(refreshed.nodes.get('connection-state').textContent, 'Offline');
    assert.match(refreshed.persistentStorage.get(ADMIN_KEY_REVOCATION), /^[0-9a-f-]{36}$/);
    assert.equal((await browser({ session })).nodes.get('connection-state').textContent, 'Offline');
});

test('legacy credentials are removed from both browser stores without using them', async () => {
    const storage = new Map([[ADMIN_KEY_STORAGE, 'old-tab-secret']]);
    const persistentStorage = new Map([[ADMIN_KEY_STORAGE, 'old-persistent-secret']]);
    const app = await browser({ storage, persistentStorage });
    assert.equal(storage.has(ADMIN_KEY_STORAGE), false);
    assert.equal(persistentStorage.has(ADMIN_KEY_STORAGE), false);
    assert.equal(app.calls.length, 1, 'only probe the server session');
    assert.equal(app.calls[0][0], '/api/admin/auth/session');
    assert.equal(app.nodes.get('token').value, '');
});

test('wrong passwords and expired sessions clear credentials and sensitive dashboard data', async () => {
    const session = { authenticated: false };
    const app = await browser({ session, fetcher: async () => reply(401) });
    app.nodes.get('token').value = 'wrong-password';
    app.nodes.get('connect-form').emit('submit');
    await flush();
    assert.equal(app.nodes.get('token').value, '');
    assert.equal(app.nodes.get('connection-state').textContent, 'Offline');
    assert.equal(app.nodes.get('access-details').open, true);
    const expired = await browser({ session: { authenticated: true }, fetcher: async () => reply(401) });
    assert.equal(expired.nodes.get('connection-state').textContent, 'Offline');
    assert.equal(expired.nodes.get('audience-total').textContent, '—');
});

test('blocked browser storage does not prevent login or server logout', async () => {
    const app = await browser({ storageBlocked: true });
    app.nodes.get('token').value = 'password';
    app.nodes.get('connect-form').emit('submit');
    await flush();
    assert.equal(app.nodes.get('connection-state').textContent, 'Connected');
    app.nodes.get('wipe-key').emit('click');
    await flush();
    assert.equal(app.nodes.get('connection-state').textContent, 'Offline');
    assert.ok(app.calls.some(([path]) => path.endsWith('/logout')));
});

test('cross-tab sign-out cancels a pending restore and ignores its late response', async () => {
    let resolve;
    const app = await browser({ authFetcher: () => new Promise(done => { resolve = done; }) });
    app.events.storage({ key: ADMIN_KEY_REVOCATION, newValue: 'nonsecret-revocation' });
    resolve(reply());
    await flush();
    assert.equal(app.nodes.get('connection-state').textContent, 'Offline');
    assert.equal(app.calls.length, 1);
});

test('failed server logout clears displayed data and asks the user to retry revocation', async () => {
    const app = await browser({ authFetcher: async path => reply(path.endsWith('/logout') ? 503 : 200) });
    assert.equal(app.nodes.get('connection-state').textContent, 'Connected');
    app.nodes.get('wipe-key').emit('click');
    await flush();
    assert.equal(app.nodes.get('connection-state').textContent, 'Offline');
    assert.equal(app.nodes.get('status').dataset.tone, 'error');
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

test('Shipping filters orders, warns on re-export, syncs tracking and ends at export', async () => {
    const pickup = { ...order, number: order.payment.number, packeta_point_id: '79', packeta_point_name: 'Praha',
        status: 'paid', can_ship: 1, packeta_exported_at: '2026-11-20 12:00:00' };
    const app = await browser({ session: { authenticated: true }, fetcher: path => {
        if (path.endsWith('/shipping/export')) return new Response('version 8', { headers: { 'Content-Type': 'text/csv' } });
        if (path.endsWith('/shipping/sync')) return json({ imported: 1, skipped: 0 });
        if (path.includes('/shipping')) return json({ orders: path.endsWith('status=paid') ? [pickup] : [pickup, { ...order, id: 2 }],
            environment: 'production', next_before: null });
        return reply();
    } });
    const { nodes, calls } = app;
    nodes.get('nav-shipping').emit('click');
    await flush();
    assert.equal(app.location.hash, '#shipping');
    const list = nodes.get('shipping-orders');
    assert.match(textOf(list), /Exported/);
    const all = nodes.get('shipping-all');
    all.checked = true;
    all.emit('change');
    assert.equal(nodes.get('shipping-export').disabled, true);
    assert.equal(nodes.has('shipping-ship'), false);
    nodes.get('shipping-status').value = 'paid';
    nodes.get('shipping-status').emit('change');
    await flush();
    assert.equal(list.children.length, 1);
    assert.equal(all.checked, false);
    all.checked = true;
    all.emit('change');
    assert.equal(nodes.get('shipping-export').disabled, false);
    nodes.get('shipping-export').emit('click');
    await flush();
    const body = action => JSON.parse(calls.find(([path]) => path.endsWith('/shipping/' + action))[1].body);
    assert.deepEqual(body('export'), { ids: [1], confirm: 'EXPORT_RISKY' });
    assert.equal(all.checked, false);
    nodes.get('shipping-code').value = ' d-abc-xm-12345678 ';
    nodes.get('shipping-sync').emit('submit');
    await flush();
    assert.deepEqual(body('sync'), { shipment: 'D-ABC-XM-12345678' });
    assert.ok(!calls.some(([path]) => path.endsWith('/shipping/ship')));
    nodes.get('wipe-key').emit('click');
    await flush();
    assert.equal(list.children.length, 0);
    assert.equal(nodes.get('shipping-panel').hidden, true);
});

test('Codes tab generates eight characters, accepts custom codes and clears the list on sign-out', async () => {
    const codes = [];
    const { nodes } = await browser({ session: { authenticated: true }, fetcher: (path, options) => {
        if (!path.endsWith('/codes')) return reply();
        if (options.method === 'POST') {
            const data = JSON.parse(options.body);
            codes.push({ ...data, enabled: 1 });
            return json(data);
        }
        if (options.method === 'PUT') Object.assign(codes[0], JSON.parse(options.body));
        if (options.method === 'DELETE') {
            assert.deepEqual(JSON.parse(options.body), { code: 'HOLIDAY' });
            codes.pop();
        }
        return json({ codes });
    } });
    nodes.get('nav-codes').click();
    await flush();
    assert.equal(nodes.get('codes-view').hidden, false);
    nodes.get('code-generate').click();
    assert.match(nodes.get('code-name').value, /^[A-Z0-9]{8}$/);
    nodes.get('code-name').value = 'HOLIDAY';
    nodes.get('code-kind').value = 'percent';
    nodes.get('code-kind').emit('change');
    assert.equal(nodes.get('code-value').max, '100');
    nodes.get('code-value').value = '20';
    nodes.get('code-form').emit('submit');
    await flush();
    const list = nodes.get('codes-list');
    assert.match(textOf(list), /HOLIDAY 20% off · Active/);
    list.children[0].children[1].children[0].click();
    await flush();
    assert.match(textOf(list), /Disabled/);
    list.children[0].children[1].children[1].click();
    await flush();
    assert.match(textOf(list), /No discount codes yet/);
    nodes.get('wipe-key').click();
    await flush();
    assert.equal(list.children.length, 0);
    assert.equal(nodes.get('codes-panel').hidden, true);
});

test('Stock tab restocks, sets zero, pages through history and clears on sign-out', async () => {
    const item = { variant: 'black', quantity: 3, version: 4 };
    const change = { variant: 'black', created_at: '2026-12-28 10:00:00', reason: 'order',
        order_number: 'DS-0000001', quantity_before: 4, quantity_after: 3 };
    const app = await browser({ session: { authenticated: true }, fetcher: (path, options) => {
        if (path.endsWith('/stock')) return json({ stock: [item] });
        if (path.endsWith('/stock/history')) return json({ history: [change], next_before: 2 });
        if (path.endsWith('/stock/history?before=2')) return json({ history: [{ ...change, reason: 'opening',
            order_number: null, quantity_before: null, quantity_after: 4 }], next_before: null });
        if (path.endsWith('/restock')) {
            assert.equal(options.method, 'POST');
            assert.deepEqual(JSON.parse(options.body), { variant: 'black', quantity: 5, version: 4 });
            Object.assign(change, { reason: 'restock', order_number: null, quantity_before: 3, quantity_after: 8 });
            return json({ item: { ...item, quantity: 8, version: 5 } });
        }
        if (path.endsWith('/stock/set')) {
            assert.equal(options.method, 'POST');
            assert.deepEqual(JSON.parse(options.body), { variant: 'black', quantity: 0, version: 5, expected_quantity: 8 });
            Object.assign(change, { reason: 'set', quantity_before: 8, quantity_after: 0 });
            return json({ item: { ...item, quantity: 0, version: 6 } });
        }
        return reply();
    } });
    app.nodes.get('nav-stock').emit('click');
    await flush();
    assert.equal(app.location.hash, '#stock');
    assert.equal(app.nodes.get('stock-view').hidden, false);
    const list = app.nodes.get('stock-items');
    assert.match(textOf(list), /DigiShot Noir 3 in stock/);
    const changes = app.nodes.get('stock-changes');
    assert.match(textOf(changes), /Order reserved · DS-0000001 .*4 → 3/);
    const older = app.nodes.get('stock-older');
    older.emit('click');
    await flush();
    assert.match(textOf(changes), /Order reserved .*Opening balance/);
    assert.equal(older.hidden, true);
    const [form] = list.children;
    const input = form.children[1].children[0].children[0];
    input.value = '5';
    form.emit('submit');
    await flush();
    assert.match(textOf(list), /8 in stock/);
    assert.match(textOf(changes), /Restock .*3 → 8/);
    assert.equal(input.value, '');
    input.value = '0';
    form.emit('submit', { submitter: form.children[1].children[2] });
    await flush();
    assert.match(textOf(list), /0 in stock/);
    assert.match(textOf(changes), /Stock set manually .*8 → 0/);
    assert.equal(changes.children.length, 1);
    app.nodes.get('wipe-key').emit('click');
    await flush();
    assert.equal(list.hidden, true);
    assert.equal(list.children.length, 0);
    assert.equal(changes.children.length, 0);
});

test('a failed history refresh leaves the successful restock visible', async () => {
    let updated = false;
    const app = await browser({ session: { authenticated: true }, fetcher: path => {
        if (path.endsWith('/stock')) return json({ stock: [{ variant: 'black', quantity: 3, version: 1 }] });
        if (path.endsWith('/restock')) {
            updated = true;
            return json({ item: { variant: 'black', quantity: 5, version: 2 } });
        }
        if (path.endsWith('/stock/history')) {
            if (updated) throw new Error('Offline');
            return json({ history: [], next_before: null });
        }
        return reply();
    } });
    app.nodes.get('nav-stock').emit('click');
    await flush();
    const [form] = app.nodes.get('stock-items').children;
    form.children[1].children[0].children[0].value = '2';
    form.emit('submit');
    await flush();
    assert.match(textOf(form), /5 in stock/);
    assert.match(app.nodes.get('status').textContent, /stock was updated. Refresh to reload history/);
});

test('dashboard switches between newsletter and orders with one connection and supports history', async () => {
    const app = await browser({ session: { authenticated: true }, fetcher: shopReply });
    assert.equal(app.calls.length, 2, 'orders load only when their view is opened');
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
    assert.ok(app.calls.every(([, options]) => options.credentials === 'same-origin' && !options.headers.Authorization));
    assert.ok(app.calls.every(([, options]) => options.redirect === 'error' && options.referrerPolicy === 'no-referrer' && options.cache === 'no-store'));
    app.nodes.get('payment-settings-toggle').emit('click');
    assert.equal(app.nodes.get('payment-settings').hidden, false);
    app.location.hash = '#compose'; app.events.popstate();
    assert.equal(app.nodes.get('compose-view').hidden, false);
    assert.equal(app.nodes.get('subject').value, 'Unsaved campaign');
    app.location.hash = '#campaigns'; app.events.hashchange();
    assert.equal(app.nodes.get('campaigns-view').hidden, false);
    app.nodes.get('wipe-key').emit('click');
    await flush();
    assert.doesNotMatch(textOf(app.nodes.get('orders')), /customer@example/);
    assert.equal(app.nodes.get('orders-refresh').disabled, true);
    assert.equal(app.nodes.get('payment-settings').hidden, true);
});

test('orders deep link auto-connects; settings and status actions use the shared authenticated client', async () => {
    const app = await browser({ hash: '#orders', session: { authenticated: true }, fetcher: shopReply });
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

test('orders offer one confirmed invoice action for an eligible historical order', async () => {
    let issued = false;
    const app = await browser({ hash: '#orders', session: { authenticated: true }, fetcher: (path, options) => {
        if (path.endsWith('/orders/1/invoice') && options.method === 'POST') {
            issued = true;
            return json({ invoice_number: '202600001' });
        }
        if (path.includes('/orders')) return json({ orders: [{ ...order, status: 'paid', packeta_exported_at: '2026-11-20 12:00:00',
            can_issue_invoice: !issued, invoice_number: issued ? '202600001' : null }], next_before: null });
        return shopReply(path, options);
    } });
    const buttons = node => [node, ...node.children.flatMap(buttons)];
    const list = app.nodes.get('orders');
    const form = buttons(list).find(node => node.children.some(child => child.textContent === 'Issue and email invoice'));
    const dates = buttons(form).filter(node => node.type === 'date');
    dates[0].value = '2026-11-19';
    dates[1].value = '2026-11-23';
    form.emit('submit');
    await flush();
    const request = app.calls.find(([path]) => path.endsWith('/orders/1/invoice'));
    assert.deepEqual(JSON.parse(request[1].body), { confirm: 'ISSUE_INVOICE', sale_date: '2026-11-19', delivery_date: '2026-11-23' });
    assert.doesNotMatch(textOf(list), /Issue and email invoice/);
    assert.match(textOf(list), /Download invoice/);
});

test('exported orders can complete proof of purchase without changing the invoice sale date', async () => {
    let delivery = null;
    const app = await browser({ hash: '#orders', session: { authenticated: true }, fetcher: (path, options) => {
        if (path.endsWith('/orders/1/proof') && options.method === 'POST') {
            delivery = JSON.parse(options.body).delivery_date;
            return json({ success: true });
        }
        if (path.includes('/orders')) return json({ orders: [{ ...order, status: 'paid', packeta_exported_at: '2026-11-20 12:00:00', invoice_number: '202600001',
            sale_date: '2026-11-19', delivery_date: delivery, proof_issued_at: delivery }], next_before: null });
        return shopReply(path, options);
    } });
    const nodes = node => [node, ...node.children.flatMap(nodes)];
    const list = app.nodes.get('orders');
    const form = nodes(list).find(node => node.children.some(child => child.textContent === 'Email proof of purchase'));
    const [sale, delivered] = nodes(form).filter(node => node.type === 'date');
    assert.equal(sale.readOnly, true);
    assert.equal(delivered.required, true);
    delivered.value = '2026-11-23';
    form.emit('submit');
    await flush();
    const request = app.calls.find(([path]) => path.endsWith('/orders/1/proof'));
    assert.deepEqual(JSON.parse(request[1].body), { confirm: 'ISSUE_PROOF', sale_date: '2026-11-19', delivery_date: '2026-11-23' });
    assert.doesNotMatch(textOf(list), /Email proof of purchase/);
    assert.match(textOf(list), /Download proof of purchase/);
});

test('wiping while orders load prevents late responses from restoring customer data', async () => {
    let resolveOrders;
    const app = await browser({ hash: '#orders', session: { authenticated: true }, fetcher: (path, options) =>
        path.endsWith('/orders') ? new Promise(resolve => { resolveOrders = resolve; }) : shopReply(path, options) });
    assert.ok(resolveOrders);
    app.nodes.get('wipe-key').emit('click');
    resolveOrders(json({ orders: [order], next_before: null }));
    await flush();
    assert.equal(app.nodes.get('connection-state').textContent, 'Offline');
    assert.doesNotMatch(textOf(app.nodes.get('orders')), /DS-0000001|customer@example/);
    assert.equal(app.nodes.get('save-settings').disabled, true);
});

test('cancelling unpaid Stripe Checkout removes the order from the main view and moves it to cancelled orders', async () => {
    let current = { ...order, payment_method: 'stripe', has_stripe_session: 1 };
    const app = await browser({ hash: '#orders', session: { authenticated: true }, fetcher: (path, options) => {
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
    buttons(app.nodes.get('orders')).find(node => node.textContent === 'Cancel order').emit('click');
    await flush();
    const update = app.calls.find(([path]) => path.endsWith('/orders/1/status'));
    assert.deepEqual(JSON.parse(update[1].body), { status: 'cancelled', previous: 'awaiting_payment' });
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

test('order status deep links, pagination and refresh keep the selected filter', async () => {
    const app = await browser({ hash: '#claimed-payment-orders', session: { authenticated: true }, fetcher: (path, options) =>
        path.includes('/orders') ? json({ orders: [{ ...order, status: 'claimed_payment' }], next_before: path.includes('before=') ? null : 1 }) : shopReply(path, options) });
    assert.equal(app.nodes.get('orders-view').hidden, false);
    assert.equal(app.nodes.get('orders-title').textContent, 'Claimed payment');
    assert.equal(app.nodes.get('older').hidden, false);
    app.nodes.get('older').emit('click');
    await flush();
    assert.ok(app.calls.some(([path]) => path.endsWith('/orders?status=claimed_payment&before=1')));
    assert.equal(app.nodes.get('older').hidden, true);
    app.nodes.get('orders-refresh').emit('click');
    await flush();
    assert.equal(app.calls.at(-1)[0], '/api/admin/shop/orders?status=claimed_payment');
    for (const value of ['awaiting_payment', 'paid', 'exported']) {
        app.nodes.get(`nav-${value.replaceAll('_', '-')}-orders`).emit('click');
        await flush();
        assert.equal(app.calls.at(-1)[0], `/api/admin/shop/orders?status=${value}`);
    }
    app.nodes.get('nav-orders').emit('click');
    await flush();
    assert.equal(app.calls.at(-1)[0], '/api/admin/shop/orders');
});

test('switching order views during a request discards the previous view response', async () => {
    let resolveActive, resolveCancelled;
    const app = await browser({ hash: '#orders', session: { authenticated: true }, fetcher: (path, options) =>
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
    assert.match(textOf(app.nodes.get('orders')), /No matching orders/);
    assert.equal(app.nodes.get('order-count').textContent, '(0)');
});
