import { EmailMessage } from 'cloudflare:email';
import worker from './worker.ts';
import { buildConfirmationMime } from './functions/lib/confirmation-mime.ts';

export { WaitlistRateLimiter } from './functions/lib/rate-limiter.js';

function confirmationEnv(env) {
    if (!env.EMAIL) return env;
    return {
        ...env,
        EMAIL: {
            // The structured API controls MIME headers itself. Use raw MIME to
            // explicitly encode the subject and both bodies consistently.
            send: message => env.EMAIL.send(new EmailMessage(
                message.from.email, message.to, buildConfirmationMime(message),
            )),
        },
    };
}

export default {
    fetch(request, env, ctx) {
        return worker.fetch(request, confirmationEnv(env), ctx);
    },
    scheduled(controller, env, ctx) {
        return worker.scheduled(controller, confirmationEnv(env), ctx);
    },
};
