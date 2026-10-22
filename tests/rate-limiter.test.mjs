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
    if (url.searchParams.has('seed')) {
        await stub.seedForTest(Number(url.searchParams.get('seed')), Number(url.searchParams.get('resetAt')));
        return new Response('seeded');
    }
    if (url.searchParams.has('daily')) {
        const method = url.searchParams.get('daily');
        const result = url.searchParams.has('now')
            ? await stub.dailyAtForTest(method, Number(url.searchParams.get('now')))
            : await stub.limitDaily(method);
        return Response.json(result, { status: result.success ? 200 : 503 });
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
                    async seedForTest(count, resetAt) {
                        await this.ctx.storage.put('window', { count, resetAt });
                    }
                    async dailyAtForTest(method, now) {
                        const original = Date.now;
                        Date.now = () => now;
                        try { return await this.limitDaily(method); }
                        finally { Date.now = original; }
                    }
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

test('daily 1000 POST / 10000 GET caps serialize across Workers and persist independently across restarts', async t => {
    const persist = mkdtempSync(join(tmpdir(), 'digishot-daily-'));
    let mf = runtime(persist);
    t.after(() => mf.dispose());
    let callers = await Promise.all(['caller-a', 'caller-b'].map(name => mf.getWorker(name)));
    const resetAt = (Math.floor(Date.now() / 86400000) + 1) * 86400000;
    for (const [method, cap] of [['POST', 1000], ['GET', 10000]]) {
        const key = `daily:v1:${method}`;
        await callers[0].fetch(`https://example.test/?key=${key}&seed=${cap - 1}&resetAt=${resetAt}`);
        const burst = await Promise.all(Array.from({ length: 12 }, (_, index) =>
            callers[index % 2].fetch(`https://example.test/?key=${key}&daily=${method}`)));
        assert.equal(burst.filter(r => r.status === 200).length, 1, `${method}: last slot claimed once`);
        assert.equal(burst.filter(r => r.status === 503).length, 11);
        for (const response of burst) {
            const body = await response.json();
            assert.equal(body.success, response.status === 200);
            const expected = Math.ceil((resetAt - Date.now()) / 1000);
            assert.ok(body.retryAfter >= expected && body.retryAfter <= expected + 2);
        }
    }
    await mf.dispose();
    mf = runtime(persist);
    callers = await Promise.all(['caller-a', 'caller-b'].map(name => mf.getWorker(name)));
    for (const method of ['GET', 'POST']) {
        const response = await callers[1].fetch(`https://example.test/?key=daily:v1:${method}&daily=${method}`);
        assert.equal(response.status, 503, `${method}: exhausted budget survives restart`);
    }
    // Exhausting global budgets must not affect the separate per-IP objects.
    assert.equal((await callers[0].fetch('https://example.test/?key=post:another-ip&max=5')).status, 200);
});

test('daily windows reset at UTC midnight rather than 24 hours after the first request', async t => {
    const mf = runtime(mkdtempSync(join(tmpdir(), 'digishot-midnight-')));
    t.after(() => mf.dispose());
    const caller = await mf.getWorker('caller-a');
    const midnight = Date.UTC(2099, 0, 2);
    const key = 'daily:utc-test';
    await caller.fetch(`https://example.test/?key=${key}&seed=999&resetAt=${midnight}`);
    const call = now => caller.fetch(`https://example.test/?key=${key}&daily=POST&now=${now}`);
    const last = await call(midnight - 1000);
    assert.equal(last.status, 200);
    assert.deepEqual(await last.json(), { success: true, retryAfter: 1 });
    assert.equal((await call(midnight - 1)).status, 503);
    const fresh = await call(midnight);
    assert.equal(fresh.status, 200);
    assert.deepEqual(await fresh.json(), { success: true, retryAfter: 86400 });
});
