import type { ServerEnv } from '../env.ts';
import type { OrderPayment } from './shop.ts';

interface PaymentDraft {
    scope: 'digishot-payment-v1';
    environment: string;
    request_id: string;
    receipt_hash: string;
    customer_hash: string;
    payment: Omit<OrderPayment, 'payment_method'>;
}

async function signingKey(env: ServerEnv) {
    if (!env.TURNSTILE_SECRET) throw new Error('PAYMENT_SIGNING_UNAVAILABLE');
    return crypto.subtle.importKey('raw', new TextEncoder().encode(env.TURNSTILE_SECRET),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
}

export async function verifyPaymentDraft(value: unknown, env: ServerEnv, requestId: string,
    receiptHash: string, customerHash: string): Promise<PaymentDraft['payment'] | null> {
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
