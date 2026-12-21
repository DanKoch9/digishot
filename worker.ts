import { orderEmailEnv } from './src/server/order-email.ts';
import { reconcileStripeOrders } from './src/server/routes/stripe.ts';
import { handleRequest } from './src/server/request-handler.ts';
import { processDueCampaigns } from './src/server/lib/campaign-delivery.ts';
import { processOrderNotifications } from './src/server/lib/order-notifications.ts';
import { processPacketaShipments } from './src/server/lib/packeta.ts';

export { AdminAuthenticator } from './src/server/lib/admin-authenticator.ts';
export { WaitlistRateLimiter } from './src/server/lib/rate-limiter.ts';

export default {
    fetch(request, env, ctx) {
        return handleRequest(request, orderEmailEnv(env), ctx);
    },

    scheduled(_controller, env, ctx) {
        const serverEnv = orderEmailEnv(env);
        ctx.waitUntil(processDueCampaigns(serverEnv).catch(() => {
            console.error(JSON.stringify({ event: 'campaign_schedule_failed' }));
        }));
        ctx.waitUntil(reconcileStripeOrders(serverEnv).catch(() => {
            console.error(JSON.stringify({ event: 'stripe_reconciliation_failed' }));
        }));
        ctx.waitUntil(processPacketaShipments(serverEnv).catch(() => {
            console.error(JSON.stringify({ event: 'packeta_schedule_failed' }));
        }));
        ctx.waitUntil(processOrderNotifications(serverEnv).catch(() => {
            console.error(JSON.stringify({ event: 'order_notification_processor_failed' }));
        }));
    },
} satisfies ExportedHandler<Cloudflare.Env>;
