import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { BOOTSTRAP_STATEMENTS } from '../src/server/lib/schema.ts';
import { PASSWORD_HASH, PASSWORD } from './helpers/admin-session.mjs';
import { workerModules } from './helpers/worker-modules.mjs';

const origin = 'https://admin.trydigishot.com';
const fixture = `
    import worker, { AdminAuthenticator } from './worker.ts';
    export { WaitlistRateLimiter } from './worker.ts';
    export class TestAuthenticator extends AdminAuthenticator {
        async seedForTest(kind) {
            await this.ctx.storage.put(kind, { count: kind === 'day' ? 100 : 5, resetAt: Date.now() + 60000 });
        }
    }
    export default { async fetch(request, env, ctx) {
        const url = new URL(request.url);
        if (url.pathname === '/__test/cap') {
            const stub = env.ADMIN_AUTHENTICATOR.getByName(url.searchParams.get('id') || 'cap-test');
            if (url.searchParams.has('seed')) await stub.seedForTest(url.searchParams.get('seed'));
            return Response.json(await stub.verify('not-a-password'));
        }
        return worker.fetch(request, env, ctx);
    } };
`;

test('PBKDF2 login and persisted login caps run inside the real Durable Object runtime', async t => {
    const persist = mkdtempSync(join(tmpdir(), 'digishot-auth-'));
    t.after(() => rmSync(persist, { recursive: true, force: true }));
    function runtime() {
        return new Miniflare(convertV4MiniflareOptions({ resourcePersistencePath: persist, workers: [{
            name: 'auth-runtime', compatibilityDate: '2025-02-04', compatibilityFlags: ['nodejs_compat'],
            modules: [{ type: 'ESModule', path: fileURLToPath(new URL('../auth-runtime-fixture.mjs', import.meta.url)), contents: fixture }, ...workerModules()],
            bindings: { ENVIRONMENT: 'production', EMAIL_ADMIN_TOKEN: PASSWORD_HASH },
            d1Databases: ['DB'],
            durableObjects: {
                ADMIN_AUTHENTICATOR: { className: 'TestAuthenticator', useSQLite: true },
                SHOP_RATE_LIMITER: { className: 'WaitlistRateLimiter', useSQLite: true },
            },
        }] }));
    }
    let mf = runtime();
    t.after(() => mf.dispose());
    const db = await mf.getD1Database('DB');
    await db.batch(BOOTSTRAP_STATEMENTS.map(sql => db.prepare(sql)));
    const login = password => mf.dispatchFetch(origin + '/api/admin/auth/login', {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
    });
    assert.equal((await login('wrong')).status, 401);
    const start = performance.now();
    const signedIn = await login(PASSWORD);
    t.diagnostic(`Local Workers runtime password login: ${Math.round(performance.now() - start)} ms wall time (not a production CPU measurement).`);
    assert.equal(signedIn.status, 200, await signedIn.clone().text());
    const cookie = signedIn.headers.get('Set-Cookie').split(';')[0];
    const headers = { Cookie: cookie };
    assert.equal((await mf.dispatchFetch(origin + '/api/admin/shop/orders', { headers })).status, 200);
    assert.equal((await mf.dispatchFetch(origin + '/api/admin/shop/orders', { headers })).status, 200);
    const logout = await mf.dispatchFetch(origin + '/api/admin/auth/logout', { method: 'POST', headers: { ...headers, Origin: origin } });
    assert.equal(logout.status, 200);
    assert.equal((await mf.dispatchFetch(origin + '/api/admin/auth/session', { headers })).status, 401);
    assert.deepEqual(await (await mf.dispatchFetch(origin + '/__test/cap?seed=minute&id=minute-cap-test')).json(), { status: 'limited' });
    assert.deepEqual(await (await mf.dispatchFetch(origin + '/__test/cap?seed=day')).json(), { status: 'limited' });
    await mf.dispose();
    mf = runtime();
    assert.deepEqual(await (await mf.dispatchFetch(origin + '/__test/cap')).json(), { status: 'limited' }, 'daily cap survives a process restart');
});
