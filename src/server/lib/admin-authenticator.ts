import { DurableObject } from 'cloudflare:workers';
import { adminPasswordHash } from './admin.ts';
import { parseAdminPasswordHash, verifyAdminPassword } from './admin-password.ts';
import { sessionDigest } from './admin-session.ts';

/** A dedicated SQLite DO runs the KDF under the DO CPU budget, not Free's 10 ms Worker budget. */
export class AdminAuthenticator extends DurableObject<Cloudflare.Env> {
    async verify(password: string): Promise<{ status: 'ok' | 'limited' | 'unconfigured'; verified?: boolean; credentialHash?: string }> {
        const configured = adminPasswordHash(this.env);
        if (!parseAdminPasswordHash(configured)) return { status: 'unconfigured' };
        if (typeof password !== 'string' || !password.length || new TextEncoder().encode(password).length > 1024) {
            return { status: 'ok', verified: false };
        }
        // Persist both caps before expensive work. Only two small records are retained;
        // no timer/alarm keeps this object active between sign-ins.
        const allowed = await this.ctx.storage.transaction(async txn => {
            const now = Date.now();
            let minute = await txn.get<{ count: number; resetAt: number }>('minute');
            let day = await txn.get<{ count: number; resetAt: number }>('day');
            if (!minute || minute.resetAt <= now) minute = { count: 0, resetAt: now + 60_000 };
            if (!day || day.resetAt <= now) day = { count: 0, resetAt: (Math.floor(now / 86_400_000) + 1) * 86_400_000 };
            if (minute.count >= 5 || day.count >= 100) return false;
            minute.count++;
            day.count++;
            await txn.put({ minute, day });
            return true;
        });
        if (!allowed) return { status: 'limited' };
        let verified: boolean;
        try { verified = verifyAdminPassword(password, configured!); }
        finally { password = ''; }
        return { status: 'ok', verified, credentialHash: await sessionDigest(configured!) };
    }
}
