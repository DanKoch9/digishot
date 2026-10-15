import { EmailMessage } from 'cloudflare:email';
import { buildConfirmationMime } from './lib/confirmation-mime.ts';
import type { ServerEnv } from './env.ts';

/** Adapt the native email binding once for both request and scheduled work. */
export function confirmationEnv(env: Cloudflare.Env): ServerEnv {
    const email = env.EMAIL;
    return {
        ...env,
        EMAIL: email ? {
            // Raw MIME preserves the encoded subject and both UTF-8 bodies.
            send: message => email.send(new EmailMessage(
                message.from.email, message.to, buildConfirmationMime(message),
            )),
        } : undefined,
    };
}
