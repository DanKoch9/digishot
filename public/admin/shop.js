import { VARIANTS } from '../product.js';

const byId = id => document.getElementById(id);

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

// Orders share the dashboard's connection, request cancellation and action lock.
export function createOrders({ api, run, status, focusKey }) {
    const money = cents => new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK' }).format(cents / 100);
    const labels = { awaiting_payment: 'Awaiting payment', claimed_payment: 'Claimed payment', paid: 'Paid', exported: 'Exported', cancelled: 'Cancelled', invoice: 'Invoice', credit_note: 'Credit note', proof: 'Proof of purchase' };
    const emailStatus = value => value === 'sent' ? 'accepted by email provider' : value;
    let settings, nextBefore, count = 0, loaded = false;
    let orderStatus = '', viewRevision = 0;

    function populate(value) {
        settings = value;
        const form = byId('settings-form');
        for (const [name, value] of Object.entries(settings)) {
            const field = form.elements.namedItem(name);
            if (!field) continue;
            if (name === 'enabled') field.checked = !!value;
            else field.value = name.endsWith('_cents') ? (value / 100).toFixed(2) : value;
        }
    }

    function action(text, task, confirmation) {
        const button = element('button', 'studio-button studio-secondary', text);
        button.type = 'button';
        button.dataset.orderAction = '';
        button.addEventListener('click', () => {
            if (confirmation && !confirm(confirmation)) return;
            run(task);
        });
        return button;
    }

    function retryButton(order, step) {
        return action(step ? `Retry customer email: ${labels[step].toLowerCase()}` : 'Retry owner notification', async () => {
            await api(`orders/${order.id}/retry-email`, 'POST', { confirm: 'RETRY', ...(step ? { step } : {}) });
            await loadOrders();
            status('Email queued for retry.', 'success');
        }, 'Check provider delivery logs first. Retrying an uncertain email may send a duplicate. Retry?');
    }

    function purchaseDocument(order) {
        const proof = !!order.invoice_number;
        const cod = order.payment_method === 'cod';
        const panel = element('details', 'studio-order-emails');
        const form = element('form', 'studio-order-actions');
        const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date());
        const sale = element('input');
        sale.type = 'date';
        sale.required = true;
        sale.max = today;
        sale.value = order.sale_date || '';
        sale.readOnly = !!order.sale_date;
        const saleLabel = element('label', '', 'Sale date');
        saleLabel.append(sale);
        form.append(saleLabel);
        const delivery = element('input');
        if (order.packeta_exported_at) {
            delivery.type = 'date';
            delivery.required = proof || cod;
            delivery.min = sale.value;
            delivery.max = today;
            sale.addEventListener('change', () => { delivery.min = sale.value; });
            const deliveryLabel = element('label', '', proof || cod ? 'Delivery date' : 'Delivery date if delivered');
            deliveryLabel.append(delivery);
            form.append(deliveryLabel);
        }
        const submit = element('button', 'studio-button studio-secondary', proof ? 'Email proof of purchase' : 'Issue and email invoice');
        submit.type = 'submit';
        submit.dataset.orderAction = '';
        form.append(submit);
        form.addEventListener('submit', event => {
            event.preventDefault();
            const destination = order.packeta_point_id ? order.packeta_point_name : `${order.street}, ${order.postal_code} ${order.city}`;
            if (!confirm([`${submit.textContent} for ${order.payment.number} to ${order.email}?`,
                `Sale date: ${sale.value}`, `Delivery date: ${delivery.value || 'pending'}`, `Destination: ${destination}`,
                proof ? 'The original invoice will stay unchanged.' : 'Check that no invoice was issued elsewhere.',
                'The document will be dated today. This cannot be undone.'].join('\n'))) return;
            run(async () => {
                const res = await api(`orders/${order.id}/${proof ? 'proof' : 'invoice'}`, 'POST', {
                    confirm: proof ? 'ISSUE_PROOF' : 'ISSUE_INVOICE', sale_date: sale.value, delivery_date: delivery.value || null,
                });
                await loadOrders();
                status(proof ? 'Proof of purchase queued for email.' : `Invoice ${res.invoice_number} issued and queued for email.`, 'success');
            });
        });
        panel.append(element('summary', '', proof ? 'Proof of purchase' : cod ? 'Verify Packeta collected payment before issuing the invoice' : 'Issue missing invoice'),
            element('p', '', 'Use the confirmed sale date. For delivered orders, use the actual delivery or pickup date, not the shipping date.'), form);
        return panel;
    }

    function renderOrder(order) {
        const article = element('article', 'studio-campaign studio-order');
        const heading = element('h3', '', order.payment.number);
        heading.id = `order-${order.id}`;
        article.setAttribute('aria-labelledby', heading.id);
        const top = element('div', 'studio-campaign-top');
        const title = element('div');
        title.append(heading, element('p', 'studio-campaign-date', `${order.created_at} UTC · ${order.variant} · 1 camera`));
        const stage = order.packeta_exported_at && order.status !== 'cancelled' ? 'exported' : order.status;
        const badge = element('span', 'studio-badge', labels[stage] || stage);
        badge.dataset.status = stage;
        top.append(title, badge);
        const details = element('div', 'studio-order-details');
        const customer = element('div');
        customer.append(element('span', 'studio-label', 'Customer'), element('strong', '', order.name),
            element('p', '', `${order.email} · ${order.phone}`),
            ...(order.packeta_point_id ? [element('p', '', `Packeta: ${order.packeta_point_name} (ID ${order.packeta_point_id})`)] : []),
            element('p', '', `${order.street}\n${order.postal_code} ${order.city}, ${order.country}`));
        const simulated = order.packeta_packet_id?.startsWith('TEST-');
        if (simulated) {
            customer.append(element('p', '', `Simulated Packeta shipment · ${order.packeta_packet_id} · Do not ship`));
        } else if (order.packeta_barcode) {
            const track = element('p', '');
            track.append('Shipment: ');
            const link = element('a', '', order.packeta_barcode);
            link.href = `https://tracking.packeta.com/cs/?id=${encodeURIComponent(order.packeta_barcode)}`;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            track.append(link);
            customer.append(track);
        } else if (order.packeta_status && order.packeta_status !== 'created') {
            customer.append(element('p', 'studio-muted', `Packeta shipment: ${order.packeta_status}${order.packeta_error ? ` (${order.packeta_error})` : ''}`));
        }
        if (order.note) customer.append(element('p', 'studio-muted', `Delivery note: ${order.note}`));
        const payment = element('div');
        const stripe = order.payment_method === 'stripe';
        const cod = order.payment_method === 'cod';
        payment.append(element('span', 'studio-label', 'Total'), element('strong', '', money(order.payment.total_cents)));
        if (order.discount_code) payment.append(element('p', '', `${order.discount_code} · −${money(order.discount_cents)}`));
        if (stripe) {
            payment.append(element('p', '', 'Stripe payment'));
            if (order.stripe_refunded_cents) payment.append(element('p', '', `Refunded: ${money(order.stripe_refunded_cents)}`));
            if (['pending', 'failed'].includes(order.stripe_refund_status)) {
                payment.append(element('p', '', order.stripe_refund_status === 'pending' ? 'Refund pending' : 'Refund failed'));
            }
            if (order.stripe_disputed) payment.append(element('p', '', 'Payment disputed. Review in Stripe.'));
        }
        else if (cod) payment.append(element('p', '', 'Cash on delivery via Packeta'));
        else payment.append(element('p', '', `Variable symbol: ${order.variable_symbol}`), element('p', '', `Pay by ${order.due_date}`));
        if (order.invoice_number) payment.append(element('p', '', `Invoice: ${order.invoice_number}${order.invoice_issued_at ? ` (${order.invoice_issued_at})` : ''}`));
        if (order.sale_date) payment.append(element('p', '', `Sale: ${order.sale_date}${order.delivery_date ? ` · Delivered: ${order.delivery_date}` : ''}`));
        if (order.credit_note_number) payment.append(element('p', '', `Credit note: ${order.credit_note_number}${order.credit_note_issued_at ? ` (${order.credit_note_issued_at})` : ''}`));
        details.append(customer, payment);
        const notifications = element('details', 'studio-order-emails');
        notifications.append(element('summary', '', 'Email delivery'));
        notifications.append(element('p', '', `Owner · To: jan.michalek@trydigishot.com · CC: support@trydigishot.com · ${emailStatus(order.notification_status)}${order.notification_error ? ` (${order.notification_error})` : ''}`));
        for (const job of order.customer_emails || []) {
            notifications.append(element('p', '', `Customer · ${labels[job.step]} · ${emailStatus(job.status)}${job.error_code ? ` (${job.error_code})` : ''}`));
        }
        const actions = element('div', 'studio-order-actions');
        const transitions = { awaiting_payment: stripe || cod ? ['cancelled'] : ['paid', 'cancelled'],
            claimed_payment: ['paid', 'cancelled'], paid: stripe ? [] : ['cancelled'] };
        for (const value of order.packeta_exported_at ? [] : transitions[order.status] || []) {
            const cancelStripe = stripe && value === 'cancelled';
            actions.append(action(cancelStripe ? 'Cancel order' : `Mark ${labels[value].toLowerCase()}`, async () => {
                await api(`orders/${order.id}/status`, 'POST', { status: value, previous: order.status });
                await loadOrders();
                status('Order updated.', 'success');
            }, cancelStripe ? `Cancel order ${order.payment.number} and close Stripe checkout?`
                : `${order.payment.number}: mark ${labels[value].toLowerCase()}?${value === 'paid' ? ' Verify the transfer in your bank first.' : ''}`));
        }
        if (stripe && order.status === 'paid' && order.has_stripe_session && !order.stripe_disputed
            && order.stripe_refund_status !== 'succeeded') {
            const label = order.stripe_refund_status === 'pending' ? 'Check or retry refund' : 'Refund remaining payment';
            const refund = element('button', 'studio-button studio-secondary', label);
            refund.type = 'button';
            refund.dataset.orderAction = '';
            refund.addEventListener('click', () => run(async () => {
                if (!confirm('Refund the remaining Stripe payment to the buyer’s original payment method?')) return;
                const result = await api(`orders/${order.id}/refund`, 'POST', { confirm: 'REFUND' });
                await refresh();
                status(result.status === 'succeeded' ? 'Stripe refund confirmed.'
                    : result.status === 'failed' ? 'Stripe refund failed.' : 'Stripe refund pending.',
                result.status === 'failed' ? 'error' : 'success');
            }));
            actions.append(refund);
        }
        if (order.invoice_number) {
            const invoiceLink = element('a', 'studio-button studio-secondary', 'Download invoice (PDF)');
            invoiceLink.href = `/api/admin/shop/orders/${order.id}/invoice`;
            invoiceLink.target = '_blank';
            invoiceLink.rel = 'noopener noreferrer';
            actions.append(invoiceLink);
        }
        if (order.proof_issued_at) {
            const link = element('a', 'studio-button studio-secondary', 'Download proof of purchase (PDF)');
            link.href = `/api/admin/shop/orders/${order.id}/invoice?type=proof`;
            actions.append(link);
        }
        if (order.credit_note_number) {
            const creditLink = element('a', 'studio-button studio-secondary', 'Download credit note (PDF)');
            creditLink.href = `/api/admin/shop/orders/${order.id}/invoice?type=credit_note`;
            creditLink.target = '_blank';
            creditLink.rel = 'noopener noreferrer';
            actions.append(creditLink);
        } else if (!stripe && order.invoice_number) {
            actions.append(action('Issue credit note', async () => {
                const res = await api(`orders/${order.id}/credit-note`, 'POST', { confirm: 'CREDIT_NOTE' });
                await loadOrders();
                status(`Credit note ${res.credit_note_number} issued and queued for customer.`, 'success');
            }, `Issue credit note (dobropis) for ${order.payment.number} after refunding the customer? This cannot be undone.`));
        }
        if (['failed', 'uncertain'].includes(order.notification_status)) actions.append(retryButton(order));
        for (const job of order.customer_emails || []) {
            if ([order.status, 'paid', 'invoice', 'credit_note', 'proof'].includes(job.step) && ['failed', 'uncertain'].includes(job.status)) actions.append(retryButton(order, job.step));
        }
        article.append(top, details, notifications);
        if (order.can_issue_invoice || (order.invoice_number && order.packeta_exported_at && !order.delivery_date)) {
            article.append(purchaseDocument(order));
        }
        if (actions.children.length) {
            const footer = element('div', 'studio-campaign-bottom');
            footer.append(actions);
            article.append(footer);
        }
        return article;
    }

    function emptyState(offline = false) {
        const empty = element('div', 'studio-empty');
        const icon = element('span', 'studio-empty-icon', '▢');
        icon.setAttribute('aria-hidden', 'true');
        empty.append(icon, element('h3', '', offline ? 'Your orders, at a glance' : orderStatus ? 'No matching orders' : 'No orders yet'));
        if (offline) {
            empty.append(element('p', '', 'Sign in with your password to manage orders and payment settings.'));
            const button = element('button', 'studio-button studio-secondary', 'Connect to your workspace');
            button.type = 'button';
            button.addEventListener('click', focusKey);
            empty.append(button);
        }
        return empty;
    }

    async function loadOrders(older = false) {
        const revision = viewRevision;
        const params = new URLSearchParams();
        if (orderStatus) params.set('status', orderStatus);
        if (older && nextBefore) params.set('before', nextBefore);
        const data = await api(`orders${params.size ? `?${params}` : ''}`);
        if (revision !== viewRevision) return false;
        const articles = data.orders.map(renderOrder);
        if (older) byId('orders').append(...articles);
        else byId('orders').replaceChildren(...(articles.length ? articles : [emptyState()]));
        count = (older ? count : 0) + data.orders.length;
        byId('order-count').textContent = `(${count})`;
        nextBefore = data.next_before;
        byId('older').hidden = !nextBefore;
        return true;
    }

    async function refresh() {
        const revision = viewRevision;
        const data = await api('settings');
        if (revision !== viewRevision) return;
        // Preserve unsaved payment settings when refreshing the order list.
        if (!settings) populate(data.settings);
        byId('sending-status').hidden = false;
        byId('sending-status').textContent = data.sending_available
            ? 'Owner and customer emails are sent when an order is placed or updated. In dev, use “Process pending emails” for retries. Provider acceptance does not confirm inbox delivery.'
            : 'Email delivery is disabled or unavailable in this environment. Emails remain queued.';
        byId('process-emails').hidden = !data.sending_available;
        loaded = await loadOrders();
    }

    function setView(value) {
        const title = value === 'cancelled' ? 'Cancelled orders' : labels[value];
        byId('orders-title').textContent = title || 'Orders';
        byId('orders-list-title').textContent = title || 'Recent orders';
        if (orderStatus !== value) {
            orderStatus = value;
            viewRevision++;
            loaded = false;
            nextBefore = undefined;
            count = 0;
            byId('order-count').textContent = '';
            byId('older').hidden = true;
            byId('orders').replaceChildren(emptyState(!settings));
        }
        return value ? `Orders / ${labels[value]}` : 'Orders';
    }

    function updateControls({ connected, busy }) {
        for (const id of ['payment-settings-toggle', 'orders-refresh', 'process-emails', 'older']) byId(id).disabled = !connected || busy;
        byId('export-invoices').hidden = !connected;
        byId('save-settings').disabled = !connected || busy || !settings;
        for (const field of byId('settings-form').elements) field.disabled = !connected || busy || !settings;
        document.querySelectorAll('[data-order-action]').forEach(button => { button.disabled = !connected || busy; });
        byId('orders').setAttribute('aria-busy', String(connected && busy));
        byId('orders-refresh').setAttribute('aria-busy', String(connected && busy));
    }

    function reset() {
        viewRevision++;
        settings = undefined;
        nextBefore = undefined;
        count = 0;
        loaded = false;
        byId('settings-form').reset();
        byId('payment-settings').hidden = true;
        byId('payment-settings-toggle').setAttribute('aria-expanded', 'false');
        byId('sending-status').textContent = '';
        byId('sending-status').hidden = true;
        byId('order-count').textContent = '';
        byId('older').hidden = true;
        byId('orders').replaceChildren(emptyState(true));
    }

    byId('orders-focus-key').addEventListener('click', focusKey);
    byId('payment-settings-toggle').addEventListener('click', () => {
        const panel = byId('payment-settings');
        panel.hidden = !panel.hidden;
        byId('payment-settings-toggle').setAttribute('aria-expanded', String(!panel.hidden));
        if (!panel.hidden) byId('payment-settings-title').focus({ preventScroll: true });
    });
    byId('settings-form').addEventListener('submit', event => {
        event.preventDefault();
        const form = event.currentTarget;
        // Capture before run() disables form fields; disabled fields are omitted by FormData.
        const body = Object.fromEntries(new FormData(form));
        body.vs_prefix = settings.vs_prefix;
        body.enabled = form.elements.namedItem('enabled').checked ? 1 : 0;
        for (const name of ['price_cents', 'shipping_cents']) body[name] = Math.round(Number(body[name]) * 100);
        body.due_days = Number(body.due_days);
        body.version = settings?.version;
        run(async () => {
            const data = await api('settings', 'PUT', body);
            populate(data.settings);
            status('Settings saved. Existing orders keep their original payment details.', 'success');
        });
    });
    byId('orders-refresh').addEventListener('click', () => run(async () => {
        await refresh();
        status('Orders updated.', 'success');
    }));
    byId('older').addEventListener('click', () => run(() => loadOrders(true)));
    byId('process-emails').addEventListener('click', () => run(async () => {
        const { emails } = await api('process-emails', 'POST', {});
        status(emails.enabled
            ? `Attempted: ${emails.attempted}. Accepted by provider: ${emails.accepted}. Pending: ${emails.pending}. Sending: ${emails.sending}. Failed: ${emails.failed}. Uncertain: ${emails.uncertain}.`
            : `Email sending is disabled. Pending: ${emails.pending}.`, emails.failed > 0 || emails.uncertain > 0 ? 'error' : 'success');
        await loadOrders();
    }));

    return { refresh, updateControls, reset, setView, invalidate() { loaded = false; }, get loaded() { return loaded; } };
}

export function createShipping({ api, run, status, invalidateOrders }) {
    const list = byId('shipping-orders');
    const all = byId('shipping-all');
    const filters = ['status', 'exported', 'tracked'];
    const rows = new Map();
    let before, environment, locked = true;

    function selected() {
        return [...rows].filter(([, input]) => input.checked).map(([order]) => order);
    }

    function updateSelection() {
        const orders = selected();
        const missingPoint = orders.some(order => !order.packeta_point_id);
        const cannotShip = orders.some(order => !order.can_ship);
        all.checked = orders.length > 0 && orders.length === rows.size;
        all.indeterminate = orders.length > 0 && !all.checked;
        all.disabled = locked || !rows.size;
        byId('shipping-count').textContent = `Select all loaded (${orders.length} of ${rows.size} selected)`;
        byId('shipping-export').disabled = locked || !orders.length || missingPoint;
        byId('shipping-hint').textContent = [
            missingPoint ? 'CSV export requires a pickup point on every selected order.' : '',
            cannotShip ? 'Shipping requires payment or cash on delivery and no credit, refund or dispute.' : '',
        ].filter(Boolean).join(' ');
    }

    function render(order) {
        const row = element('label', 'studio-checkbox');
        const input = element('input');
        input.type = 'checkbox';
        input.addEventListener('change', updateSelection);
        rows.set(order, input);
        const customer = element('span', '', order.number);
        customer.append(element('small', '', order.name));
        const state = element('span', '', (order.payment_method === 'cod' ? 'COD · ' : '') + order.status.replaceAll('_', ' '));
        state.append(element('small', '', order.status === 'paid' && !order.can_ship ? 'Shipping blocked' : order.created_at.slice(0, 10)));
        const point = element('span', '', order.packeta_point_name || 'No pickup point');
        point.append(element('small', '', VARIANTS[order.variant]?.name || order.variant));
        const shipment = element('span', '', order.packeta_exported_at ? 'Exported' : 'Not exported');
        if (order.packeta_exported_at) shipment.title = `${order.packeta_exported_at} UTC`;
        shipment.append(element('small', '', order.packeta_barcode || (order.previous_packet ? 'Check Packeta' : 'No tracking')));
        row.append(input, customer, state, point, shipment);
        list.append(row);
    }

    async function refresh(older = false) {
        const params = new URLSearchParams();
        for (const key of filters) {
            const value = byId('shipping-' + key).value;
            if (value) params.set(key, value);
        }
        if (older) params.set('before', before);
        else {
            rows.clear();
            list.replaceChildren();
            byId('shipping-older').hidden = true;
        }
        const data = await api('shipping' + (params.size ? '?' + params : ''));
        environment = data.environment;
        byId('shipping-sync').hidden = environment === 'preview';
        before = data.next_before;
        byId('shipping-older').hidden = !before;
        data.orders.forEach(render);
        if (!rows.size) list.append(element('p', 'studio-muted', 'No orders match these filters.'));
    }

    function updateControls({ connected, busy }) {
        locked = !connected || busy;
        byId('shipping-offline').hidden = connected;
        byId('shipping-panel').hidden = !connected;
        for (const key of [...filters, 'refresh', 'older', 'code', 'import']) byId('shipping-' + key).disabled = locked;
        for (const input of rows.values()) input.disabled = locked;
        updateSelection();
    }

    function reset() {
        rows.clear();
        list.replaceChildren();
        for (const key of filters) byId('shipping-' + key).value = '';
        byId('shipping-code').value = '';
        byId('shipping-older').hidden = true;
    }

    all.addEventListener('change', () => {
        for (const input of rows.values()) input.checked = all.checked;
        updateSelection();
    });
    for (const key of filters) byId('shipping-' + key).addEventListener('change', () => run(refresh));
    byId('shipping-refresh').addEventListener('click', () => run(refresh));
    byId('shipping-older').addEventListener('click', () => run(() => refresh(true)));
    byId('shipping-sync').addEventListener('submit', event => {
        event.preventDefault();
        const code = byId('shipping-code');
        const shipment = code.value.trim().toUpperCase();
        run(async () => {
            status('Reading tracking numbers from Packeta…');
            const { imported, skipped } = await api('shipping/sync', 'POST', { shipment });
            invalidateOrders();
            code.value = '';
            await refresh();
            const details = skipped ? ` Skipped ${skipped} existing, unmatched or ambiguous parcels.` : '';
            status(`Imported ${imported} tracking numbers.${details} Shipping status unchanged.`, imported ? 'success' : 'error');
        });
    });
    byId('shipping-export').addEventListener('click', () => run(async () => {
        const orders = selected();
        const warnings = [];
        if (environment !== 'production') warnings.push('Test orders. Do not upload this file to Packeta.');
        const repeated = orders.filter(order => order.packeta_exported_at || order.previous_packet);
        const risky = orders.filter(order => !order.can_ship);
        if (repeated.length) warnings.push(`${repeated.length} already exported or possibly registered with Packeta. Check for duplicates.`);
        if (risky.length) warnings.push(`${risky.length} not eligible to ship. Only COD orders collect payment on delivery.`);
        if (warnings.length && !confirm(warnings.join('\n') + `\nExport all ${orders.length} orders anyway?`)) return;
        const file = await api('shipping/export', 'POST', {
            ids: orders.map(order => order.id), confirm: repeated.length || risky.length ? 'EXPORT_RISKY' : undefined,
        });
        const link = element('a');
        link.download = `${environment === 'production' ? '' : 'TEST-'}digishot-packeta-${new Date().toISOString().slice(0, 10)}.csv`;
        link.href = URL.createObjectURL(file);
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        invalidateOrders();
        await refresh();
        status(environment === 'production' ? `Exported ${orders.length} orders. Upload the CSV manually in Packeta.`
            : 'Test CSV downloaded. Do not upload it to Packeta.', 'success');
    }));
    return { refresh, updateControls, reset };
}

export function createCodes({ api, run, status }) {
    const form = byId('code-form');
    const name = byId('code-name');
    const kind = byId('code-kind');
    const value = byId('code-value');
    const list = byId('codes-list');

    async function refresh() {
        const { codes } = await api('codes');
        list.replaceChildren();
        if (!codes.length) list.append(element('p', 'studio-muted', 'No discount codes yet.'));
        for (const code of codes) {
            const row = element('div', 'studio-campaign studio-campaign-top');
            const details = element('div');
            const amount = code.kind === 'fixed' ? `${code.value} CZK` : `${code.value}%`;
            details.append(element('h3', '', code.code), element('p', 'studio-muted', `${amount} off · ${code.enabled ? 'Active' : 'Disabled'}`));
            const toggle = element('button', 'studio-button studio-secondary', code.enabled ? 'Disable' : 'Enable');
            toggle.type = 'button';
            toggle.addEventListener('click', () => run(async () => {
                await api('codes', 'PUT', { code: code.code, enabled: !code.enabled });
                await refresh();
                status(`${code.code} ${code.enabled ? 'disabled' : 'enabled'}.`, 'success');
            }));
            const remove = element('button', 'studio-button studio-secondary', 'Delete');
            remove.type = 'button';
            remove.addEventListener('click', () => {
                if (!confirm(`Delete ${code.code}? Existing orders will keep their discounts.`)) return;
                run(async () => {
                    await api('codes', 'DELETE', { code: code.code });
                    await refresh();
                    status(`Deleted ${code.code}.`, 'success');
                });
            });
            const actions = element('div', 'studio-order-actions');
            actions.append(toggle, remove);
            row.append(details, actions);
            list.append(row);
        }
    }

    byId('codes-refresh').addEventListener('click', () => run(refresh));
    byId('code-generate').addEventListener('click', () => {
        const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        name.value = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => alphabet[byte % alphabet.length]).join('');
    });
    kind.addEventListener('change', () => { value.max = kind.value === 'percent' ? '100' : '999999'; });
    form.addEventListener('submit', event => {
        event.preventDefault();
        run(async () => {
            const { code } = await api('codes', 'POST', { code: name.value.trim(), kind: kind.value, value: Number(value.value) });
            name.value = '';
            await refresh();
            status(`Created ${code}.`, 'success');
        });
    });
    return {
        refresh,
        updateControls({ connected, busy }) {
            byId('codes-offline').hidden = connected;
            byId('codes-panel').hidden = !connected;
            byId('codes-panel').disabled = byId('codes-refresh').disabled = !connected || busy;
        },
        reset() {
            form.reset();
            value.max = '999999';
            list.replaceChildren();
        },
    };
}

export function createStock({ api, run, status }) {
    const list = byId('stock-items');
    const changes = byId('stock-changes');
    const older = byId('stock-older');
    const reasons = { opening: 'Opening balance', order: 'Order reserved', cancelled: 'Reservation released', restock: 'Restock', set: 'Stock set manually' };
    const rows = new Map();
    let nextBefore;

    async function loadHistory(before) {
        const { history, next_before } = await api(before ? `stock/history?before=${before}` : 'stock/history');
        if (!before) changes.replaceChildren();
        for (const entry of history) {
            const row = element('li', 'studio-campaign-bottom text-sm');
            const details = element('div');
            const reason = reasons[entry.reason] + (entry.order_number ? ` · ${entry.order_number}` : '');
            details.append(element('strong', '', VARIANTS[entry.variant].name),
                element('p', 'studio-field-help', `${reason} · ${entry.created_at} UTC`));
            const balance = entry.quantity_before === null ? String(entry.quantity_after)
                : `${entry.quantity_before} → ${entry.quantity_after}`;
            row.append(details, element('span', 'font-semibold', balance));
            changes.append(row);
        }
        nextBefore = next_before;
        older.hidden = !nextBefore;
    }

    function renderItem({ variant, quantity, version }) {
        let row = rows.get(variant);
        if (!row) {
            const name = VARIANTS[variant].name;
            const form = element('form', 'studio-campaign studio-campaign-top flex-wrap');
            form.setAttribute('aria-label', `Manage ${name} stock`);
            const details = element('div');
            const count = element('p', 'studio-campaign-date');
            details.append(element('h2', 'text-sm font-semibold', name), count);
            const controls = element('div', 'studio-order-actions items-center max-w-full');
            const label = element('label', 'studio-label', 'Units');
            const input = element('input');
            input.type = 'number';
            input.min = '0';
            input.step = '1';
            input.required = input.disabled = true;
            const button = element('button', 'studio-button studio-primary', 'Restock (+)');
            const setButton = element('button', 'studio-button studio-secondary', 'Set stock to');
            button.type = setButton.type = 'submit';
            button.disabled = setButton.disabled = true;
            label.append(input);
            controls.append(label, button, setButton);
            form.append(details, controls);
            list.append(form);
            row = { count, input, button, setButton };
            rows.set(variant, row);
            form.addEventListener('submit', event => {
                event.preventDefault();
                const set = event.submitter === setButton;
                const body = { variant, quantity: Number(input.value), version: row.version };
                if (set) {
                    if (body.quantity === row.quantity) return status(`${name} already has ${row.quantity} in stock.`);
                    if (!confirm(`Set ${name} available stock from ${row.quantity} to ${body.quantity}?`)) return;
                    body.expected_quantity = row.quantity;
                } else if (body.quantity < 1) {
                    return status('Enter at least one unit to restock.', 'error');
                }
                run(async () => {
                    const { item } = await api(set ? 'stock/set' : 'stock/restock', 'POST', body);
                    renderItem(item);
                    input.value = '';
                    try {
                        await loadHistory();
                    } catch {
                        throw new Error(`${name} stock was updated. Refresh to reload history.`);
                    }
                    status(`${name} stock updated.`, 'success');
                });
            });
        }
        row.count.textContent = `${quantity} in stock`;
        row.quantity = quantity;
        row.version = version;
    }

    async function refresh() {
        const { stock } = await api('stock');
        stock.forEach(renderItem);
        await loadHistory();
    }

    function updateControls({ connected, busy }) {
        byId('stock-refresh').disabled = !connected || busy;
        byId('stock-offline').hidden = connected;
        byId('stock-history').hidden = !connected;
        older.disabled = !connected || busy;
        list.hidden = !connected;
        list.setAttribute('aria-busy', String(connected && busy));
        for (const { input, button, setButton } of rows.values()) input.disabled = button.disabled = setButton.disabled = !connected || busy;
    }

    function reset() {
        rows.clear();
        list.replaceChildren();
        changes.replaceChildren();
        nextBefore = null;
        older.hidden = true;
    }

    older.addEventListener('click', () => run(() => loadHistory(nextBefore)));
    byId('stock-refresh').addEventListener('click', () => run(async () => {
        await refresh();
        status('Stock updated.', 'success');
    }));
    return { refresh, updateControls, reset };
}
