import type { ServerEnv } from '../env.ts';
import { orderNumber, packetaWidgetConfigured, type ShopOrder } from './shop.ts';

const PACKETA_API_URL = 'https://www.zasilkovna.cz/api/rest';
const PACKETA_WEIGHT_KG = '0.3';
const LABEL_FORMATS = new Set(['A6 on A6', 'A6 on A4', 'A7 on A4']);

export function packetaFulfillmentEnabled(env: ServerEnv): boolean {
    if (env.ENVIRONMENT === 'preview') return packetaWidgetConfigured(env);
    return ['production', 'local'].includes(env.ENVIRONMENT)
        && /^\S{16,128}$/.test(env.PACKETA_API_PASSWORD?.trim() ?? '');
}

function xmlEscape(value: string): string {
    return value
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&apos;');
}

export function splitCustomerName(fullName: string): { name: string; surname: string } {
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    if (parts.length <= 1) {
        const single = parts[0] || 'Customer';
        return { name: single, surname: single };
    }
    return { name: parts.slice(0, -1).join(' '), surname: parts.at(-1)! };
}

function safeFaultCode(xml: string): string {
    const raw = xml.match(/<fault>\s*([^<]+?)\s*<\/fault>/)?.[1]?.trim() ?? '';
    return /^[A-Za-z0-9_.-]{1,64}$/.test(raw) ? raw : 'PACKETA_FAULT';
}

function buildCreatePacketXml(order: Pick<ShopOrder, 'id' | 'name' | 'email' | 'phone' | 'packeta_point_id' | 'price_cents' | 'shipping_cents'>, password: string, eshop?: string): string {
    const { name, surname } = splitCustomerName(order.name);
    const total = ((order.price_cents + order.shipping_cents) / 100).toFixed(2);
    const sender = eshop?.trim();
    return [
        '<createPacket>',
        `  <apiPassword>${xmlEscape(password)}</apiPassword>`,
        '  <packetAttributes>',
        `    <number>${xmlEscape(orderNumber(order))}</number>`,
        `    <name>${xmlEscape(name)}</name>`,
        `    <surname>${xmlEscape(surname)}</surname>`,
        `    <email>${xmlEscape(order.email)}</email>`,
        `    <phone>${xmlEscape(order.phone)}</phone>`,
        `    <addressId>${xmlEscape(order.packeta_point_id)}</addressId>`,
        `    <value>${total}</value>`,
        '    <currency>CZK</currency>',
        `    <weight>${PACKETA_WEIGHT_KG}</weight>`,
        ...(sender ? [`    <eshop>${xmlEscape(sender)}</eshop>`] : []),
        '  </packetAttributes>',
        '</createPacket>',
    ].join('\n');
}

export interface PacketaShipmentResult {
    outcome: 'unconfigured' | 'not_eligible' | 'created' | 'failed' | 'uncertain';
    packeta_packet_id?: string;
    packeta_barcode?: string;
    packeta_error?: string;
}

export async function createPacketaShipment(
    env: ServerEnv,
    orderId: number,
    { retryUncertain = false }: { retryUncertain?: boolean } = {},
): Promise<PacketaShipmentResult> {
    if (!packetaFulfillmentEnabled(env)) return { outcome: 'unconfigured' };
    const allowed = retryUncertain ? "('pending', 'failed', 'uncertain')" : "('pending', 'failed')";
    const order = await env.DB.prepare(`UPDATE shop_orders
        SET packeta_status = 'creating', packeta_claimed_at = ?, packeta_error = NULL
        WHERE id = ? AND environment = ? AND status = 'paid' AND credit_note_number IS NULL
          AND packeta_point_id != '' AND packeta_packet_id IS NULL
          AND (packeta_status IS NULL OR packeta_status IN ${allowed})
          AND stripe_refund_requested_at IS NULL AND stripe_refunded_cents = 0 AND stripe_disputed = 0
        RETURNING id, name, email, phone, packeta_point_id, price_cents, shipping_cents`)
        .bind(Date.now(), orderId, env.ENVIRONMENT)
        .first<Pick<ShopOrder, 'id' | 'name' | 'email' | 'phone' | 'packeta_point_id' | 'price_cents' | 'shipping_cents'>>();
    if (!order) return { outcome: 'not_eligible' };

    // Packeta has no sandbox. Never submit preview orders, even if a real secret is present.
    if (env.ENVIRONMENT === 'preview') {
        const packetId = `TEST-${orderNumber(order)}`;
        await env.DB.prepare(`UPDATE shop_orders SET packeta_packet_id = ?, packeta_status = 'created',
            packeta_barcode = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND environment = 'preview' AND packeta_status = 'creating'`)
            .bind(packetId, order.id).run();
        return { outcome: 'created', packeta_packet_id: packetId };
    }

    try {
        const xml = buildCreatePacketXml(order, env.PACKETA_API_PASSWORD!.trim(), env.PACKETA_ESHOP);
        const response = await fetch(PACKETA_API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/xml; charset=utf-8' },
            body: xml,
            signal: AbortSignal.timeout(10000),
        });
        const body = await response.text();
        if (!response.ok) throw new Error(`HTTP_${response.status}`);
        const status = body.match(/<status>\s*([^<]+?)\s*<\/status>/)?.[1]?.trim();
        if (status === 'ok') {
            const packetId = body.match(/<id>\s*(\d{1,20})\s*<\/id>/)?.[1]?.trim();
            const barcode = body.match(/<barcode>\s*([A-Za-z0-9 -]{4,32})\s*<\/barcode>/)?.[1]?.trim();
            if (!packetId || !barcode) throw new Error('MALFORMED_OK');
            await env.DB.prepare(`UPDATE shop_orders
                SET packeta_packet_id = ?, packeta_barcode = ?, packeta_status = 'created',
                    packeta_error = NULL, updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND environment = ? AND packeta_status = 'creating'`)
                .bind(packetId, barcode, orderId, env.ENVIRONMENT).run();
            return { outcome: 'created', packeta_packet_id: packetId, packeta_barcode: barcode };
        }
        if (status === 'fault') {
            const fault = safeFaultCode(body);
            await env.DB.prepare(`UPDATE shop_orders
                SET packeta_status = 'failed', packeta_error = ?
                WHERE id = ? AND environment = ? AND packeta_status = 'creating'`)
                .bind(fault, orderId, env.ENVIRONMENT).run();
            return { outcome: 'failed', packeta_error: fault };
        }
        throw new Error('UNKNOWN_STATUS');
    } catch {
        console.error(JSON.stringify({ event: 'packeta_create_uncertain' }));
        await env.DB.prepare(`UPDATE shop_orders
            SET packeta_status = 'uncertain', packeta_error = 'PACKETA_UNCERTAIN'
            WHERE id = ? AND environment = ? AND packeta_status = 'creating'`)
            .bind(orderId, env.ENVIRONMENT).run();
        return { outcome: 'uncertain', packeta_error: 'PACKETA_UNCERTAIN' };
    }
}

export async function processPacketaShipments(env: ServerEnv): Promise<{
    enabled: boolean; attempted: number; created: number; failed: number; uncertain: number;
}> {
    await env.DB.prepare(`UPDATE shop_orders
        SET packeta_status = 'uncertain', packeta_error = 'CLAIM_EXPIRED'
        WHERE environment = ? AND packeta_status = 'creating' AND packeta_claimed_at < ?`)
        .bind(env.ENVIRONMENT, Date.now() - 10 * 60_000).run();
    const result = { enabled: packetaFulfillmentEnabled(env), attempted: 0, created: 0, failed: 0, uncertain: 0 };
    if (!result.enabled) return result;
    const due = await env.DB.prepare(`SELECT id FROM shop_orders
        WHERE environment = ? AND status = 'paid' AND credit_note_number IS NULL
          AND packeta_point_id != '' AND packeta_packet_id IS NULL
          AND (packeta_status IS NULL OR packeta_status = 'pending')
          AND stripe_refund_requested_at IS NULL AND stripe_refunded_cents = 0 AND stripe_disputed = 0
        ORDER BY id LIMIT 10`).bind(env.ENVIRONMENT).all<{ id: number }>();
    for (const row of due.results) {
        const outcome = await createPacketaShipment(env, row.id);
        if (outcome.outcome === 'not_eligible' || outcome.outcome === 'unconfigured') continue;
        result.attempted++;
        if (outcome.outcome === 'created') result.created++;
        else if (outcome.outcome === 'failed') result.failed++;
        else if (outcome.outcome === 'uncertain') result.uncertain++;
    }
    return result;
}

export async function fetchPacketaLabelPdf(
    env: ServerEnv,
    packetId: string,
    format = 'A6 on A6',
): Promise<Uint8Array | null> {
    if (env.ENVIRONMENT === 'preview' || !packetaFulfillmentEnabled(env)
        || !/^\d{1,20}$/.test(packetId) || !LABEL_FORMATS.has(format)) return null;
    const xml = [
        '<packetLabelPdf>',
        `  <apiPassword>${xmlEscape(env.PACKETA_API_PASSWORD!.trim())}</apiPassword>`,
        `  <packetId>${packetId}</packetId>`,
        `  <format>${format}</format>`,
        '  <offset>0</offset>',
        '</packetLabelPdf>',
    ].join('\n');
    try {
        const response = await fetch(PACKETA_API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/xml; charset=utf-8' },
            body: xml,
            signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) return null;
        const body = await response.text();
        if (body.match(/<status>\s*([^<]+?)\s*<\/status>/)?.[1]?.trim() !== 'ok') return null;
        const b64 = body.match(/<result>\s*([A-Za-z0-9+/=\s]+?)\s*<\/result>/)?.[1]?.replace(/\s+/g, '');
        if (!b64) return null;
        const raw = atob(b64);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        if (bytes.length < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46 || bytes[4] !== 0x2d) {
            return null;
        }
        return bytes;
    } catch {
        console.error(JSON.stringify({ event: 'packeta_label_fetch_failed' }));
        return null;
    }
}
