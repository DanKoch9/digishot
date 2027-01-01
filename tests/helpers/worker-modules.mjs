import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { unstable_splitSqlQuery } from 'wrangler';

export async function bootstrapD1(db) {
    const schema = readFileSync(new URL('../../schema.sql', import.meta.url), 'utf8');
    await db.batch(unstable_splitSqlQuery(schema).map(sql => db.prepare(sql)));
}

/** Bundle the real entrypoint and npm cryptography code, keeping platform imports native. */
export function workerModules() {
    const entry = fileURLToPath(new URL('../../worker.ts', import.meta.url));
    const result = buildSync({
        entryPoints: [entry], bundle: true, write: false, format: 'esm',
        platform: 'neutral', mainFields: ['module', 'main'], target: 'es2022', conditions: ['workerd', 'worker', 'browser'],
        external: ['cloudflare:*', 'node:*'],
    });
    return [{ type: 'ESModule', path: entry, contents: result.outputFiles[0].text }];
}
