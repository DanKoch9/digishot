import { DurableObject } from 'cloudflare:workers';

// One object per IP and operation. Storage survives isolate eviction/restarts.
export class WaitlistRateLimiter extends DurableObject<Cloudflare.Env> {
    async limit(maxRequests: number): Promise<{ success: boolean }> {
        if (maxRequests !== 5 && maxRequests !== 30) throw new Error('Invalid rate limit');
        return this.ctx.storage.transaction(async txn => {
            const now = Date.now();
            let window = await txn.get<{ count: number; resetAt: number }>('window');
            if (!window || window.resetAt <= now) {
                window = { count: 0, resetAt: now + 60_000 };
                await txn.setAlarm(window.resetAt);
            }
            if (window.count >= maxRequests) return { success: false };
            window.count++;
            await txn.put('window', window);
            return { success: true };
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
