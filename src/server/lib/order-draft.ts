import type { ServerEnv } from '../env.ts';
import { hashToken, paymentDetails, type OrderPayment, type ShopSettings } from './shop.ts';

interface PaymentDraft {
    scope: 'digishot-payment-v1';
    environment: string;
    request_id: string;
    receipt_hash: string;
    customer_hash: string;
    payment: OrderPayment;
}

async function signingKey(env: ServerEnv) {
    if (!env.TURNSTILE_SECRET) throw new Error('PAYMENT_SIGNING_UNAVAILABLE');
    return crypto.subtle.importKey('raw', new TextEncoder().encode(env.TURNSTILE_SECRET),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function createPaymentDraft(env: ServerEnv, settings: ShopSettings, requestId: string,
    receiptHash: string, customerHash: string, variant: string) {
    // A stable reference needs no reservation or customer record before “I paid”.
    const digest = await hashToken(`digishot-payment-v1:${env.ENVIRONMENT}:${requestId}`);
    const digits = 10 - settings.vs_prefix.length;
    const symbol = settings.vs_prefix + String(BigInt(`0x${digest}`) % (10n ** BigInt(digits))).padStart(digits, '0');
    const collision = await env.DB.prepare('SELECT request_id FROM shop_orders WHERE variable_symbol = ?')
        .bind(symbol).first<{ request_id: string }>();
    if (collision && collision.request_id !== requestId) throw new Error('PAYMENT_REFERENCE_UNAVAILABLE');
    const due = new Date(Date.now() + settings.due_days * 86400000).toISOString().slice(0, 10);
    const payment: OrderPayment = { id: 0, variant, status: 'awaiting_payment',
        price_cents: settings.price_cents, shipping_cents: settings.shipping_cents,
        iban: settings.iban, recipient: settings.recipient, variable_symbol: symbol,
        constant_symbol: settings.constant_symbol, specific_symbol: settings.specific_symbol,
        due_date: due, environment: env.ENVIRONMENT,
        message_template: settings.message_template.replaceAll('{order}', `VS ${symbol}`).replaceAll('{vs}', symbol) };
    const draft: PaymentDraft = { scope: 'digishot-payment-v1', environment: env.ENVIRONMENT,
        request_id: requestId, receipt_hash: receiptHash, customer_hash: customerHash, payment };
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(draft))));
    const signature = await crypto.subtle.sign('HMAC', await signingKey(env), new TextEncoder().encode(encoded));
    const hex = Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
    return { order: paymentDetails(payment, `VS ${symbol}`), payment_draft: `${encoded}.${hex}` };
}

export async function verifyPaymentDraft(value: unknown, env: ServerEnv, requestId: string,
    receiptHash: string, customerHash: string): Promise<OrderPayment | null> {
    if (typeof value !== 'string') return null;
    const [encoded, signature, extra] = value.split('.');
    if (extra !== undefined || !encoded || !/^[a-f0-9]{64}$/.test(signature || '')) return null;
    const bytes = Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16));
    if (!await crypto.subtle.verify('HMAC', await signingKey(env), bytes, new TextEncoder().encode(encoded))) return null;
    const draft = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0)))) as PaymentDraft;
    if (draft.scope !== 'digishot-payment-v1' || draft.environment !== env.ENVIRONMENT
        || draft.request_id !== requestId || draft.receipt_hash !== receiptHash || draft.customer_hash !== customerHash
        || Date.now() >= Date.parse(`${draft.payment.due_date}T00:00:00Z`) + 86400000) return null;
    return draft.payment;
}
