import type { OrderEmailMessage } from './lib/order-email-message.ts';

declare global {
    namespace Cloudflare {
        interface Env {
            // Secrets are configured separately from wrangler.toml.
            TURNSTILE_SECRET?: string;
            STRIPE_SECRET_KEY?: string;
            STRIPE_WEBHOOK_SECRET?: string;
            PACKETA_API_PASSWORD?: string;
            EMAIL_ADMIN_TOKEN?: string;
            EMAIL_ADMIN_TOKEN_DEV?: string;
            SHOP_OPENS_AT?: string;
            BANK_TRANSFER_ENABLED?: string;
        }
    }
}

export interface OrderEmailBinding {
    send(message: OrderEmailMessage): Promise<{ messageId: string }>;
}

// All platform bindings come from Wrangler. Only the internal email adapter
// differs from the native runtime environment.
export type ServerEnv = Omit<Cloudflare.Env, 'EMAIL'> & { EMAIL?: OrderEmailBinding };
