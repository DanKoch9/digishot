import type { ConfirmationEmailMessage } from './lib/confirmation-template.ts';

declare global {
    namespace Cloudflare {
        interface Env {
            // Secrets are configured separately from wrangler.toml.
            TURNSTILE_SECRET?: string;
            STRIPE_SECRET_KEY?: string;
            STRIPE_WEBHOOK_SECRET?: string;
            EMAIL_ADMIN_TOKEN?: string;
            EMAIL_ADMIN_TOKEN_DEV?: string;
        }
    }
}

export interface ConfirmationEmailBinding {
    send(message: ConfirmationEmailMessage): Promise<{ messageId: string }>;
}

// All platform bindings come from Wrangler. Only the internal email adapter
// differs from the native runtime environment.
export type ServerEnv = Omit<Cloudflare.Env, 'EMAIL'> & { EMAIL?: ConfirmationEmailBinding };
