import { confirmationEnv } from './src/server/confirmation-email.ts';
import { handleRequest } from './src/server/request-handler.ts';
import { processDueConfirmations } from './src/server/lib/confirmations.ts';
import { processDueCampaigns } from './src/server/lib/campaign-delivery.ts';
import { processOrderNotifications } from './src/server/lib/order-notifications.ts';

export { AdminAuthenticator } from './src/server/lib/admin-authenticator.ts';
export { WaitlistRateLimiter } from './src/server/lib/rate-limiter.ts';

export default {
    fetch(request, env, ctx) {
        return handleRequest(request, confirmationEnv(env), ctx);
    },

    scheduled(_controller, env, ctx) {
        ctx.waitUntil(processOrderNotifications(confirmationEnv(env)).catch(() => {
            console.error(JSON.stringify({ event: 'order_notification_processor_failed' }));
        }));
        ctx.waitUntil(processDueCampaigns(confirmationEnv(env)).catch(() => {
            console.error(JSON.stringify({ event: 'campaign_schedule_failed' }));
        }));
        ctx.waitUntil(processDueConfirmations(confirmationEnv(env)).catch(() => {
            console.error(JSON.stringify({ event: 'confirmation_schedule_failed', code: 'PROCESSOR_ERROR' }));
        }));
    },
} satisfies ExportedHandler<Cloudflare.Env>;
