import { EmailMessage } from 'cloudflare:email';
import { buildOrderMime } from './lib/order-mime.ts';
import type { ServerEnv } from './env.ts';

/** Adapt the native email binding once for both request and scheduled work. */
export function orderEmailEnv(env: Cloudflare.Env): ServerEnv {
    const email = env.EMAIL;
    return {
        ...env,
        EMAIL: email ? {
            // The structured API delivers one order notification to both recipients.
            // Legacy single-recipient messages retain their encoded raw MIME.
            send: message => message.cc?.length ? email.send({
                from: message.from, to: message.to, cc: message.cc,
                replyTo: message.replyTo, subject: message.subject,
                html: message.html, text: message.text,
            }) : email.send(new EmailMessage(
                message.from.email, message.to, buildOrderMime(message),
            )),
        } : undefined,
    };
}
