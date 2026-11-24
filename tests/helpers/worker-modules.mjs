import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

/** Load the actual Worker graph, keeping Cloudflare imports inside workerd. */
export function workerModules() {
    return [
        'worker.ts',
        'src/server/confirmation-email.ts',
        'src/server/request-handler.ts',
        'src/server/routes/waitlist.ts',
        'src/server/routes/campaigns.ts',
        'src/server/routes/orders.ts',
        'src/server/routes/shop-admin.ts',
        ...['admin', 'campaign-delivery', 'confirmation-template', 'confirmation-mime', 'confirmations', 'schema', 'security', 'rate-limiter', 'shop', 'order-draft', 'order-notifications', 'order-email-template']
            .map(name => `src/server/lib/${name}.ts`),
    ].map(file => {
        const url = new URL(`../../${file}`, import.meta.url);
        return {
            type: 'ESModule', path: fileURLToPath(url),
            contents: stripTypeScriptTypes(readFileSync(url, 'utf8')),
        };
    });
}
