import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTestHarness } from 'wrangler';

test('Wrangler serves static assets directly and gives API/health paths precedence over matching assets', async t => {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const temp = mkdtempSync(join(tmpdir(), 'digishot-assets-'));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    const assets = join(temp, 'public');
    const write = (path, content) => {
        const file = join(assets, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
    };
    mkdirSync(assets);
    for (const file of ['terms.html', 'terms/2026-12-07-cz.pdf', 'terms/2026-12-07-en.pdf']) {
        write(file, readFileSync(join(root, 'public', file)));
    }
    for (const file of ['index.html', 'privacy.html', 'privacy.js', 'app.js', 'analytics.js', 'styles.js', '_headers']) copyFileSync(join(root, 'public', file), join(assets, file));
    for (const page of ['landing', 'order']) {
        mkdirSync(join(assets, page));
        for (const file of ['index.html', `${page}.js`]) copyFileSync(join(root, 'public', page, file), join(assets, page, file));
    }
    mkdirSync(join(assets, 'admin'));
    for (const file of ['email.html', 'email.js', 'email-model.js', 'shop.js']) copyFileSync(join(root, 'public/admin', file), join(assets, 'admin', file));
    const font = readdirSync(join(root, 'public/assets/fonts')).find(file => file.endsWith('.woff2'));
    mkdirSync(join(assets, 'assets/fonts'), { recursive: true });
    copyFileSync(join(root, 'public/assets/fonts', font), join(assets, 'assets/fonts', font));
    mkdirSync(join(assets, 'assets/cameras'), { recursive: true });
    copyFileSync(join(root, 'public/assets/cameras/camera-black.webp'), join(assets, 'assets/cameras/camera-black.webp'));
    // Colliding files prove that Worker-first routing wins before HTML redirects.
    for (const path of ['api', 'api/waitlist', 'api/waitlist/config', 'api/health', 'api/unknown', 'health']) {
        write(`${path}/index.html`, '<h1>Must not serve this asset</h1>');
    }
    // Load the actual configuration; change only local test filesystem paths.
    const config = readFileSync(join(root, 'wrangler.toml'), 'utf8')
        .replace('main = "worker.ts"', `main = ${JSON.stringify(join(root, 'worker.ts'))}`)
        .replace('directory = "./public"', `directory = ${JSON.stringify(assets)}`);
    const configPath = join(temp, 'wrangler.toml');
    writeFileSync(configPath, config);
    const server = createTestHarness({ workers: [{ configPath, env: 'local' }] });
    t.after(() => server.close());
    await server.listen();

    await t.test('email studio has an uncached shell and permits its sandboxed preview', async () => {
        const response = await server.fetch('/email');
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow');
        const csp = response.headers.get('Content-Security-Policy');
        assert.match(csp, /frame-src 'self'/);
        assert.ok(!csp.includes(','), 'Admin uses one checkout-independent CSP');
        const page = await response.text();
        assert.match(page, /id="orders-view"/);
        assert.match(page, /id="campaigns-view"/);
        assert.match(page, /sandbox=""/);
        for (const path of ['/email/', '/email.html', '/admin/email', '/admin/email.html']) {
            const redirect = await server.fetch(path, { redirect: 'manual' });
            assert.equal(redirect.status, 302, path);
            assert.equal(redirect.headers.get('Location'), '/email');
        }
        const script = await server.fetch('/admin/email.js');
        assert.equal(script.status, 200);
        assert.match(script.headers.get('Content-Type'), /javascript/);
        const ordersScript = await server.fetch('/admin/shop.js');
        assert.equal(ordersScript.status, 200);
        assert.match(await ordersScript.text(), /export function createOrders/);
        for (const path of ['/admin/shop', '/admin/shop/', '/admin/shop.html']) {
            const redirect = await server.fetch(path, { redirect: 'manual' });
            assert.equal(redirect.status, 302, path);
            assert.equal(redirect.headers.get('Location'), '/email#orders');
        }
    });

    await t.test('GET and HEAD preserve content/types and asset caches; documents carry uncached fresh nonces', async () => {
        for (const [path, type, cache, filename] of [
            ['/', /^text\/html/, null],
            ['/privacy', /^text\/html/, null, 'privacy.html'],
            ['/terms', /^text\/html/, null, 'terms.html'],
            ['/terms/2026-12-07-cz.pdf', /^application\/pdf/, null],
            ['/terms/2026-12-07-en.pdf', /^application\/pdf/, null],
            ['/privacy.js', /javascript/, null],
            ['/app.js', /javascript/, null],
            ['/analytics.js', /javascript/, null],
            ['/styles.js', /javascript/, null],
            ['/landing/', /^text\/html/, null, 'landing/index.html'],
            ['/order/', /^text\/html/, null, 'order/index.html'],
            ['/landing/landing.js', /javascript/, null],
            ['/order/order.js', /javascript/, null],
            ['/assets/cameras/camera-black.webp', /^image\/webp/, 'public, max-age=0, must-revalidate'],
            [`/assets/fonts/${font}`, /font\/woff2/, 'public, max-age=31536000, immutable'],
        ]) {
            const get = await server.fetch(path);
            assert.equal(get.status, 200, path);
            assert.match(get.headers.get('Content-Type'), type);
            if (get.headers.get('Content-Type').startsWith('text/html')) {
                assert.equal(get.headers.get('ETag'), null);
                assert.equal(get.headers.get('Cache-Control'), 'no-store');
                assert.match(get.headers.get('Content-Security-Policy'), /'nonce-[A-Za-z0-9+/]{22}=='/);
            } else {
                assert.ok(get.headers.get('ETag'), path);
            }
            if (cache) assert.equal(get.headers.get('Cache-Control'), cache);
            const head = await server.fetch(path, { method: 'HEAD' });
            assert.equal(head.status, 200);
            assert.equal(await head.text(), '');
            for (const header of ['Content-Type', 'ETag', 'Cache-Control']) assert.equal(head.headers.get(header), get.headers.get(header));
            const file = filename || (path === '/' ? 'index.html' : path.slice(1));
            assert.deepEqual(Buffer.from(await get.arrayBuffer()), readFileSync(join(assets, file)));
        }
        const first = await server.fetch('/app.js');
        const cached = await server.fetch('/app.js', { headers: { 'If-None-Match': first.headers.get('ETag') } });
        assert.equal(cached.status, 304);
        assert.equal(await cached.text(), '');
        const firstDocument = await server.fetch('/');
        const nextDocument = await server.fetch('/', { headers: { 'If-None-Match': 'old-document', 'If-Modified-Since': new Date().toUTCString() } });
        assert.equal(nextDocument.status, 200);
        assert.notEqual(firstDocument.headers.get('Content-Security-Policy'), nextDocument.headers.get('Content-Security-Policy'));
    });

    await t.test('signup page URLs redirect to their only HTML document and preserve email parameters', async () => {
        for (const page of ['landing', 'order']) {
            for (const path of [`/${page}`, `/${page}.html`, `/${page}/index.html`]) {
                const response = await server.fetch(`${path}?email=tester%40example.com`, { redirect: 'manual' });
                assert.ok([301, 302, 307, 308].includes(response.status), path);
                const target = new URL(response.headers.get('Location'), 'https://trydigishot.com');
                assert.equal(target.pathname, `/${page}/`, path);
                assert.equal(target.searchParams.get('email'), 'tester@example.com');
                const document = await server.fetch(`${target.pathname}${target.search}`);
                assert.equal(document.status, 200);
                assert.equal(await document.text(), readFileSync(join(assets, page, 'index.html'), 'utf8'));
            }
        }
    });

    await t.test('privacy links keep the requested language through the static HTML redirect', async () => {
        for (const language of ['cz', 'en']) {
            const response = await server.fetch(`/privacy.html?lang=${language}`, { redirect: 'manual' });
            assert.ok([301, 302, 307, 308].includes(response.status));
            const target = new URL(response.headers.get('Location'), 'https://trydigishot.com');
            assert.equal(target.pathname, '/privacy');
            assert.equal(target.searchParams.get('lang'), language);
            const document = await server.fetch(`${target.pathname}${target.search}`);
            assert.equal(document.status, 200);
            assert.match(await document.text(), /id="privacy-en"/);
        }
    });

    await t.test('static documents allow analytics and Turnstile while blocking inline scripts', async () => {
        const response = await server.fetch('/');
        const csp = response.headers.get('Content-Security-Policy');
        assert.ok(csp);
        const scriptPolicy = csp.split(';').find(directive => directive.trim().startsWith('script-src '));
        assert.doesNotMatch(csp, /cookiebot/i);
        assert.match(scriptPolicy, /https:\/\/www\.googletagmanager\.com\/gtag\/js/);
        assert.match(scriptPolicy, /https:\/\/challenges\.cloudflare\.com/);
        assert.doesNotMatch(scriptPolicy, /unsafe-inline|unsafe-eval/);
        assert.match(csp, /script-src-attr 'none'/);
        assert.match(csp, /frame-ancestors 'none'/);
        assert.doesNotMatch(csp, /doubleclick|googleadservices|googlesyndication/);
        assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
        assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
    });

    await t.test('checkout policy blocks analytics while preserving Turnstile, Packeta and local QR rendering', async () => {
        const response = await server.fetch('/order/');
        const csp = response.headers.get('Content-Security-Policy');
        assert.match(csp, /script-src 'nonce-[^']+' 'self' https:\/\/challenges\.cloudflare\.com https:\/\/widget\.packeta\.com;/);
        assert.match(csp, /connect-src 'self' https:\/\/challenges\.cloudflare\.com https:\/\/widget\.packeta\.com https:\/\/\*\.packeta\.com;/);
        assert.match(csp, /img-src 'self' data: https:\/\/widget\.packeta\.com https:\/\/\*\.packeta\.com;/);
        assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com https:\/\/widget\.packeta\.com https:\/\/\*\.widget\.packeta\.com;/);
        assert.match(response.headers.get('Permissions-Policy'), /geolocation=\(self "https:\/\/widget\.packeta\.com"\)/);
        assert.doesNotMatch(csp, /google|analytics/);
        assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        assert.equal(response.headers.get('Strict-Transport-Security'), 'max-age=31536000');
    });

    await t.test('API requests and browser navigations reach the backend despite matching files', async () => {
        for (const headers of [{}, { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' }]) {
            for (const path of ['/api', '/api/', '/api/unknown', '/api/unknown/', '/api/waitlist', '/api/waitlist/config']) {
                const response = await server.fetch(path, { headers, redirect: 'manual' });
                assert.equal(response.status, 404, path);
                assert.equal(response.headers.get('Cache-Control'), 'no-store');
                assert.deepEqual(await response.json(), { success: false, error: `Route not found: ${path.replace(/\/+$/, '')}` });
            }
        }
        const head = await server.fetch('/api/waitlist', { method: 'HEAD' });
        assert.equal(head.status, 404);
        assert.equal(head.headers.get('Cache-Control'), 'no-store');
        assert.equal(await head.text(), '');
        const options = await server.fetch('/api/waitlist/', { method: 'OPTIONS', headers: { Origin: 'http://localhost:8787' } });
        assert.equal(options.status, 404);
        assert.equal(options.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8787');
    });

    await t.test('health endpoints win over assets for GET, HEAD and POST', async () => {
        for (const path of ['/health', '/health/', '/api/health', '/api/health/']) {
            for (const method of ['GET', 'HEAD', 'POST']) {
                const response = await server.fetch(path, { method, redirect: 'manual' });
                assert.equal(response.status, 200, path);
                assert.equal(response.headers.get('Cache-Control'), 'no-store');
                if (method === 'HEAD') assert.equal(await response.text(), '');
                else assert.equal((await response.json()).service, 'digishot-api');
            }
        }
    });

    await t.test('missing files and browser navigations return ordinary 404s without SPA fallback', async () => {
        for (const path of ['/missing', '/missing.js', '/apiary', '/healthcheck', '/_headers']) {
            for (const method of ['GET', 'HEAD']) {
                const response = await server.fetch(path, { method, headers: { Accept: 'text/html', 'Sec-Fetch-Mode': 'navigate' } });
                assert.equal(response.status, 404, path);
                assert.match(response.headers.get('Content-Type'), /^text\/plain/);
                assert.equal(await response.text(), method === 'HEAD' ? '' : 'Not Found');
            }
        }
    });
});
