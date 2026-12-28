import { orderNumber, readBodyBytes, type ShopOrder } from './shop.ts';

export function splitCustomerName(fullName: string): { name: string; surname: string } {
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    if (parts.length <= 1) {
        const single = parts[0] || 'Customer';
        return { name: single, surname: single };
    }
    return { name: parts.slice(0, -1).join(' '), surname: parts.at(-1)! };
}

export type PacketaOrder = Pick<ShopOrder, 'id' | 'name' | 'email' | 'phone' | 'country' | 'packeta_point_id' | 'price_cents' | 'shipping_cents' | 'payment_method'>;

function csvField(value: string) {
    if (!value) return '';
    // Keep international phone numbers intact while neutralizing spreadsheet formulas.
    if (/^[=+@-]/.test(value) && !/^\+\d+$/.test(value)) value = "'" + value;
    return `"${value.replaceAll('"', '""')}"`;
}

// https://docs.packeta.com/docs/getting-started/client-section-imports
export function buildPacketaCsv(orders: PacketaOrder[], sender = '') {
    const header = [
        '', 'Order number', 'Name', 'Surname', 'Company', 'Email', 'Phone', 'COD', 'Currency',
        'Value', 'Weight', 'Pick-up point or carrier', 'Sender indication', 'Adult content',
        'Delayed delivery', 'Street', 'House number', 'City', 'ZIP', 'Carrier pick-up point',
        'Size - width', 'Size - height', 'Size - depth', 'Note', 'Allow public tracking',
        'Allow tracking for users', 'Romania CIF Number', 'Affiliate ID',
        'Is subject to Romania logistics tax', 'Country of origin of the packet',
    ];
    const rows = orders.map(order => {
        const { name, surname } = splitCustomerName(order.name);
        const digits = order.phone.replace(/\D/g, '');
        const local = order.country === 'SK' ? digits.replace(/^0(?=\d{9}$)/, '') : digits;
        const phone = local.length === 9 ? (order.country === 'SK' ? '+421' : '+420') + local : '+' + digits.replace(/^00/, '');
        const value = Math.round((order.price_cents + order.shipping_cents) / 100);
        const fields = [
            '', orderNumber(order), name, surname, '', order.email, phone, order.payment_method === 'cod' ? String(value) : '0', 'CZK',
            String(value), '0.3', order.packeta_point_id, sender.trim(), '0',
        ];
        return fields.map(csvField).join(';') + ';'.repeat(header.length - fields.length);
    });
    return ['version 8', header.join(';'), ...rows, ''].join('\r\n');
}

export async function readPacketaShipment(password: string, shipmentId: string) {
    const secret = password.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const signal = AbortSignal.timeout(25_000);
    async function lookup(method: 'shipmentPackets' | 'packetInfo', id: string) {
        const field = method === 'shipmentPackets' ? 'shipmentId' : 'packetId';
        const response = await fetch('https://www.zasilkovna.cz/api/rest', {
            method: 'POST', redirect: 'error', signal,
            headers: { 'Content-Type': 'application/xml; charset=utf-8' },
            body: `<${method}><apiPassword>${secret}</apiPassword><${field}>${id}</${field}></${method}>`,
        });
        if (!response.ok || !response.body) throw new Error('Packeta lookup failed');
        const xml = new TextDecoder().decode(await readBodyBytes(response, 1024 * 1024));
        if (!/<status>\s*ok\s*<\/status>/.test(xml)) throw new Error('Packeta lookup failed');
        return xml;
    }

    const shipment = await lookup('shipmentPackets', shipmentId);
    const ids = [...shipment.matchAll(/<barcode>\s*Z(\d{10})\s*<\/barcode>/g)].map(match => match[1]);
    if (!ids.length || ids.length !== shipment.match(/<packet>/g)?.length) throw new Error('Invalid parcel list');

    // A delivery note contains parcel IDs. Only packetInfo supplies the store order number.
    const matches = new Map<number, string | null>();
    for (let i = 0; i < ids.length; i += 5) {
        await Promise.all(ids.slice(i, i + 5).map(async packetId => {
            const info = await lookup('packetInfo', packetId);
            const number = info.match(/<number>\s*(DS-\d{7,})\s*<\/number>/)?.[1];
            if (!number) return;
            const id = Number(number.slice(3));
            if (!Number.isSafeInteger(id) || number !== orderNumber({ id })) return;
            // Never guess which of two parcels belongs in the customer email.
            matches.set(id, matches.has(id) ? null : packetId);
        }));
    }
    return { total: ids.length, matches: [...matches].filter(([, packetId]) => packetId !== null) };
}
