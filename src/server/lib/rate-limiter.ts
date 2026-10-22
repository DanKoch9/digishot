import { DurableObject } from 'cloudflare:workers';

const DAY_MS = 86_400_000;

// Per-IP minute windows and two shared daily budgets use separate object names.
// Storage survives isolate eviction/restarts; no counter is stored in D1.
export class WaitlistRateLimiter extends DurableObject<Cloudflare.Env> {
    async limit(maxRequests: number): Promise<{ success: boolean }> {
        if (maxRequests !== 5 && maxRequests !== 30) throw new Error('Invalid rate limit');
        const { success } = await this.#consume(maxRequests, false);
        return { success };
    }

    async limitDaily(method: 'GET' | 'POST'): Promise<{ success: boolean; retryAfter: number }> {
        if (method !== 'GET' && method !== 'POST') throw new Error('Invalid daily budget');
        return this.#consume(method === 'POST' ? 1000 : 10000, true);
    }

    async #consume(maxRequests: number, daily: boolean): Promise<{ success: boolean; retryAfter: number }> {
        return this.ctx.storage.transaction(async txn => {
            const now = Date.now();
            let window = await txn.get<{ count: number; resetAt: number }>('window');
            if (!window || window.resetAt <= now) {
                window = { count: 0, resetAt: daily ? (Math.floor(now / DAY_MS) + 1) * DAY_MS : now + 60_000 };
                await txn.setAlarm(window.resetAt);
            }
            const retryAfter = Math.max(1, Math.ceil((window.resetAt - now) / 1000));
            if (window.count >= maxRequests) return { success: false, retryAfter };
            window.count++;
            await txn.put('window', window);
            return { success: true, retryAfter };
        });
    }

    async alarm(): Promise<void> {
        await this.ctx.storage.transaction(async txn => {
            const window = await txn.get<{ count: number; resetAt: number }>('window');
            if (!window || window.resetAt <= Date.now()) await txn.delete('window');
            else await txn.setAlarm(window.resetAt);
        });
    }
}
