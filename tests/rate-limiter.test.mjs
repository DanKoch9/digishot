import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const counter = stripTypeScriptTypes(readFileSync(new URL('../src/server/lib/rate-limiter.ts', import.meta.url), 'utf8'));
const caller = `export default { async fetch(request, env) {
    const url = new URL(request.url);
    const stub = env.LIMITER.getByName(url.searchParams.get('key'));
    if (url.searchParams.has('expire')) {
        await stub.expireForTest();
        return new Response('expired');
    }
    const result = await stub.limit(Number(url.searchParams.get('max') || 30));
    return Response.json(result, { status: result.success ? 200 : 429 });
}};`;

function runtime(persist) {
    return new Miniflare(convertV4MiniflareOptions({
        resourcePersistencePath: persist,
        workers: [
            ...['caller-a', 'caller-b'].map(name => ({
                name, modules: true, script: caller, compatibilityDate: '2025-02-04',
                durableObjects: { LIMITER: { className: 'TestRateLimiter', scriptName: 'counter', useSQLite: true } },
            })),
            {
                name: 'counter', modules: true, compatibilityDate: '2025-02-04',
                script: counter + `\nexport class TestRateLimiter extends WaitlistRateLimiter {
                    async expireForTest() {
                        await this.ctx.storage.put('window', {count: 30, resetAt: 0});
                        await this.alarm();
                    }
                }`,
                durableObjects: { LIMITER: { className: 'TestRateLimiter', useSQLite: true } },
            },
        ],
    }));
}

test('shared counters enforce concurrent budgets across Workers, persist across restarts, and reset on expiry', async t => {
    const persist = mkdtempSync(join(tmpdir(), 'digishot-limiter-'));
    let mf = runtime(persist);
    t.after(() => mf.dispose());
    let callers = await Promise.all(['caller-a', 'caller-b'].map(name => mf.getWorker(name)));
    const burst = async (key, max, requests) => Promise.all(Array.from({ length: requests }, (_, i) =>
        callers[i % 2].fetch(`https://example.test/?key=${key}&max=${max}`).then(r => r.status)));
    const statuses = await burst('get:one-ip', 30, 67);
    assert.equal(statuses.filter(status => status === 200).length, 30);
    assert.equal(statuses.filter(status => status === 429).length, 37);
    const posts = await burst('post:one-ip', 5, 12);
    assert.equal(posts.filter(status => status === 200).length, 5);
    assert.equal(posts.filter(status => status === 429).length, 7);
    assert.deepEqual(await burst('get:another-ip', 30, 1), [200]);
    await mf.dispose();
    mf = runtime(persist);
    callers = await Promise.all(['caller-a', 'caller-b'].map(name => mf.getWorker(name)));
    assert.deepEqual(await burst('get:one-ip', 30, 1), [429]);
    await callers[0].fetch('https://example.test/?key=get:one-ip&expire=1');
    assert.deepEqual(await burst('get:one-ip', 30, 1), [200]);
});
