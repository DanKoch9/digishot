import type { ServerEnv } from '../env.ts';

export interface ShopSettings {
    version: number; enabled: number; price_cents: number; shipping_cents: number;
    iban: string; recipient: string; message_template: string; due_days: number;
    vs_prefix: string; constant_symbol: string; specific_symbol: string;
}

export interface ShopStock {
    variant: string;
    quantity: number;
    version: number;
}

export interface DiscountCode {
    code: string;
    kind: 'fixed' | 'percent';
    value: number; // Whole CZK or percentage points.
}

export function normalizeDiscountCode(value: unknown): string | null {
    const code = typeof value === 'string' ? value.trim() : '';
    return /^[a-zA-Z0-9_-]{1,32}$/.test(code) ? code.toUpperCase() : null;
}

export function discountCents({ kind, value }: DiscountCode, settings: ShopSettings, env: ServerEnv): number | null {
    const total = settings.price_cents + settings.shipping_cents;
    // Keep the same quote for all payment methods, including whole-CZK Packeta COD.
    const unit = packetaWidgetConfigured(env) && total % 100 === 0 ? 100 : 1;
    const amount = kind === 'fixed' ? value * 100 : Math.round(settings.price_cents * value / (100 * unit)) * unit;
    const minimum = env.STRIPE_CHECKOUT_ENABLED === 'true' ? 1500 : 1;
    return amount > 0 && amount <= settings.price_cents && total - amount >= minimum ? amount : null;
}

export interface ShopOrder {
    id: number; request_id: string; receipt_hash: string; variant: string;
    name: string; email: string; phone: string; street: string; city: string;
    postal_code: string; country: 'CZ' | 'SK'; note: string;
    discount_code: string | null; discount_cents: number;
    price_cents: number; shipping_cents: number; iban: string; recipient: string;
    message_template: string; vs_prefix: string; variable_symbol: string; constant_symbol: string;
    specific_symbol: string; due_date: string; status: string; environment: string;
    created_at: string; language: 'cz' | 'en';
    payment_method: 'bank_transfer' | 'stripe' | 'cod'; stripe_session_id: string | null;
    stripe_expires_at: number | null; stripe_refunded_cents: number;
    packeta_point_id: string; packeta_point_name: string;
    packeta_exported_at: string | null;
    packeta_packet_id: string | null; packeta_barcode: string | null;
    packeta_status: 'pending' | 'creating' | 'created' | 'failed' | 'uncertain' | null;
    packeta_error: string | null; packeta_claimed_at: number | null;
    invoice_number: string | null; invoice_issued_at: string | null;
    sale_date: string | null; delivery_date: string | null; proof_issued_at: string | null;
    credit_note_number: string | null; credit_note_issued_at: string | null;
    terms_version: string;
}

// Public receipt queries never need customer details or the stored credential.
export const ORDER_PAYMENT_COLUMNS = 'id, variant, status, price_cents, shipping_cents, iban, recipient, '
    + 'variable_symbol, constant_symbol, specific_symbol, due_date, message_template, environment, payment_method, stripe_expires_at, stripe_refunded_cents';
export type OrderPayment = Pick<ShopOrder, 'id' | 'variant' | 'status' | 'price_cents' | 'shipping_cents' | 'iban'
    | 'recipient' | 'variable_symbol' | 'constant_symbol' | 'specific_symbol' | 'due_date' | 'message_template'
    | 'environment' | 'payment_method' | 'stripe_expires_at' | 'stripe_refunded_cents'>;

export const ORDER_NOTIFICATION_TO = 'jan.michalek@trydigishot.com';
export const ORDER_NOTIFICATION_CC = ['support@trydigishot.com'];
export const VARIANTS = ['blush', 'white', 'brown', 'purple', 'black'];
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const RECEIPT_TOKEN = /^[a-f0-9]{64}$/;

export function packetaWidgetConfigured(env: { PACKETA_API_KEY?: string }): boolean {
    return /^[a-f0-9]{16}$/i.test(env.PACKETA_API_KEY?.trim() ?? '');
}

export function shopAvailability(enabled: number, opensAt?: string, now = Date.now()) {
    const opening = opensAt ? Date.parse(opensAt) : null;
    const valid = opening === null || Number.isFinite(opening);
    return {
        enabled: !!enabled && valid && (opening === null || now >= opening),
        opens_at: enabled && opening !== null && valid && now < opening ? new Date(opening).toISOString() : null,
        server_time: new Date(now).toISOString(),
    };
}

export function json(value: unknown, status = 200): Response {
    return Response.json(value, { status, headers: {
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    } });
}

export async function readBodyBytes(request: Request | Response, limit: number): Promise<Uint8Array> {
    const reader = request.body?.getReader();
    if (!reader) throw new Error('INVALID_BODY');
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > limit) { await reader.cancel(); throw new Error('INVALID_BODY'); }
        chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
    if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new Error('INVALID_BODY');
    const bytes = await readBodyBytes(request, 8192);
    let decoded: string;
    try { decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes); }
    catch { throw new Error('INVALID_BODY'); }
    const body: unknown = JSON.parse(decoded);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('INVALID_BODY');
    return body as Record<string, unknown>;
}

export async function hashToken(value: string): Promise<string> {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function validIban(value: string): boolean {
    if (!/^CZ\d{22}$/.test(value)) return false;
    return BigInt(value.slice(4) + '1235' + value.slice(2, 4)) % 97n === 1n;
}

export function cleanString(value: unknown, max: number, min = 1): string | null {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    return text.length >= min && text.length <= max && !/[\x00-\x1f\x7f]/.test(text) ? text : null;
}

export function validateSettings(body: Record<string, unknown>): ShopSettings | null {
    const iban = typeof body.iban === 'string' ? body.iban.replace(/\s/g, '').toUpperCase() : '';
    const recipient = cleanString(body.recipient, 35, 0);
    const message = cleanString(body.message_template, 40);
    const prefix = typeof body.vs_prefix === 'string' ? body.vs_prefix : '!';
    const ks = typeof body.constant_symbol === 'string' ? body.constant_symbol : '!';
    const ss = typeof body.specific_symbol === 'string' ? body.specific_symbol : '!';
    if (!Number.isSafeInteger(body.version) || ![0, 1].includes(Number(body.enabled))
        || !Number.isSafeInteger(body.price_cents) || Number(body.price_cents) < 100 || Number(body.price_cents) > 99999900
        || !Number.isSafeInteger(body.shipping_cents) || Number(body.shipping_cents) < 0 || Number(body.shipping_cents) > 9999900
        || !Number.isSafeInteger(body.due_days) || Number(body.due_days) < 1 || Number(body.due_days) > 30
        || recipient === null || !message || !/^(?:[1-9]\d{0,2})?$/.test(prefix)
        || !/^\d{0,10}$/.test(ks) || !/^\d{0,10}$/.test(ss)
        || (iban !== '' && !validIban(iban))
        || (Number(body.enabled) === 1 && (!validIban(iban) || !recipient))) return null;
    return { version: Number(body.version), enabled: Number(body.enabled), price_cents: Number(body.price_cents),
        shipping_cents: Number(body.shipping_cents), iban, recipient, message_template: message,
        due_days: Number(body.due_days), vs_prefix: prefix, constant_symbol: ks, specific_symbol: ss };
}

export function orderNumber(order: Pick<ShopOrder, 'id'>): string {
    return `DS-${String(order.id).padStart(7, '0')}`;
}

export function paymentDetails(order: OrderPayment, env?: Pick<ServerEnv, 'BANK_TRANSFER_ENABLED'>) {
    const number = orderNumber(order);
    const total = order.price_cents + order.shipping_cents;
    const receipt = { number, variant: order.variant, status: order.status, price_cents: order.price_cents,
        shipping_cents: order.shipping_cents, total_cents: total, currency: 'CZK', payment_method: order.payment_method,
        test: order.environment !== 'production' };
    if (order.payment_method === 'cod') return receipt;
    if (order.payment_method === 'stripe') return { ...receipt,
        status: order.stripe_refunded_cents >= total ? 'refunded' : order.status,
        expires_at: order.stripe_expires_at,
    };
    if (env?.BANK_TRANSFER_ENABLED !== 'true') return receipt;
    const message = order.message_template.replaceAll('{order}', number).replaceAll('{vs}', order.variable_symbol).slice(0, 60);
    // ASCII transliteration keeps Czech bank interoperability and compact codes.
    const encode = (text: string) => encodeURIComponent(text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase())
        .replace(/\*/g, '%2A');
    const fields = [`ACC:${order.iban}`, `AM:${(total / 100).toFixed(2)}`, 'CC:CZK',
        `X-VS:${order.variable_symbol}`, `DT:${order.due_date.replaceAll('-', '')}`, `MSG:${encode(message)}`];
    if (order.recipient) fields.push(`RN:${encode(order.recipient)}`);
    if (order.constant_symbol) fields.push(`X-KS:${order.constant_symbol}`);
    if (order.specific_symbol) fields.push(`X-SS:${order.specific_symbol}`);
    return { ...receipt, iban: order.iban,
        recipient: order.recipient, variable_symbol: order.variable_symbol, constant_symbol: order.constant_symbol,
        specific_symbol: order.specific_symbol, due_date: order.due_date, message, spayd: 'SPD*1.0*' + fields.join('*') };
}

export async function getShopSettings(env: ServerEnv): Promise<ShopSettings> {
    const settings = await env.DB.prepare('SELECT * FROM shop_settings WHERE id = 1').first<ShopSettings>();
    if (!settings) throw new Error('SHOP_NOT_CONFIGURED');
    return settings;
}

export async function getShopStock(env: ServerEnv): Promise<ShopStock[]> {
    const stock = await env.DB.prepare('SELECT variant, quantity, version FROM shop_stock ORDER BY variant').all<ShopStock>();
    return stock.results;
}
