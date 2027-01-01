import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { generateCriticalCss } from '../scripts/critical-css.mjs';
import { IMAGE_ASSETS as manifest, setResponsiveImage } from '../public/images.js';
import { stockAnnouncement, VARIANTS } from '../public/product.js';
import { createShop } from '../public/shop.js';
import { setShopPrice } from '../public/product.js';

const controller = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

class Element {
  constructor(id, hidden = false) {
    this.id = id;
    this.tagName = id.toUpperCase();
    this.events = new Map();
    this.value = '';
    this.innerText = '';
    this.disabled = false;
    this.style = {};
    this.children = [];
    this.isConnected = true;
    this.inert = false;
    this.tabIndex = /(?:btn|input|gallery-card)$/.test(id) ? 0 : -1;
    this.dataset = {};
    const classes = new Set(hidden ? ['hidden'] : []);
    this.classList = {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name),
      toggle(name, force = !classes.has(name)) {
        if (force) classes.add(name);
        else classes.delete(name);
      }
    };
  }
  addEventListener(name, callback) {
    if (!this.events.has(name)) this.events.set(name, []);
    this.events.get(name).push(callback);
  }
  async emit(name, details = {}) {
    const event = {
      target: this, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...details
    };
    for (const callback of this.events.get(name) || []) await callback.call(this, event);
    return event;
  }
  getClientRects() {
    return this.classList.contains('hidden') || this.parentElement?.getClientRects().length === 0 ? [] : [{}];
  }
  querySelectorAll() {
    return this.children.flatMap(child => [child, ...child.querySelectorAll()]).filter(child => child.tabIndex >= 0 && !child.disabled);
  }
  querySelector() { return null; }
  getAttribute(name) { return name.startsWith('data-') ? this.dataset[name.slice(5)] : this[name]; }
  setAttribute(name, value) {
    if (name.startsWith('data-')) this.dataset[name.slice(5)] = value;
    else this[name] = value;
  }
  contains(element) { return this === element || this.children.some(child => child.contains(element)); }
  closest(selector) {
    if ((selector === '[inert]' && this.inert) || (selector === 'picture' && this.tagName === 'PICTURE')) return this;
    return this.parentElement?.closest(selector) || null;
  }
  focus() { this.ownerDocument.activeElement = this; }
  remove() { this.removed = true; }
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const reply = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

test('delivery is advertised only when the shop is open and cameras are available', () => {
  assert.equal(stockAnnouncement(undefined, 'cz'), '');
  assert.equal(stockAnnouncement({ enabled: false, total_stock: 2 }, 'en'), '');
  assert.equal(stockAnnouncement({ enabled: true, total_stock: 0 }, 'cz'), 'Vyprodáno');
  assert.equal(stockAnnouncement({ enabled: true, total_stock: 0 }, 'en'), 'Sold out');
});

test('storefront keeps purchase links and stock labels in sync with the selected colour', async t => {
  const original = globalThis.document;
  const links = [new Element('header-order'), new Element('hero-order'), new Element('mobile-order')];
  const stockLabels = [new Element('variant-stock')];
  const elements = new Map(['film-title', 'hero-discount-price', 'hero-microcopy', 'variant-active-price', 'stock-banner', 'variant-delivery'].map(id => [id, new Element(id)]));
  globalThis.document = {
    querySelectorAll: selector => ({ '[data-order-link]': links, '[data-stock-status]': stockLabels }[selector] || []),
    getElementById: id => elements.get(id),
    addEventListener() {},
  };
  t.after(() => { if (original === undefined) delete globalThis.document; else globalThis.document = original; setShopPrice(149000); });
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/shop/config');
    return reply(200, { enabled: true, total_stock: 19, price_cents: 159000, stock: { purple: 6, white: 5, brown: 0, blush: 1, black: 2 } });
  });
  let colour = 'purple', language = 'cz';
  const shop = createShop({ getLanguage: () => language, getVariant: () => colour }); shop.init(); await flush();
  for (const link of links) assert.equal(link.getAttribute('href'), '/order?variant=purple');
  assert.match(elements.get('hero-discount-price').innerText.replace(/\s/g, ''), /1590/);
  assert.equal(elements.get('film-title').textContent, 'Fotky přímo z foťáku');
  for (const [variant, label] of [['purple', 'Více než 5 kusů skladem'], ['white', '5 kusů skladem'],
    ['brown', 'Vyprodáno'], ['blush', '1 kus skladem'], ['black', '2 kusy skladem']]) {
    colour = variant;
    shop.render();
    assert.equal(elements.get('stock-banner').textContent, 'Skladem 19 ks · Doručení za 3–5 pracovních dnů od obdržení objednávky');
    assert.equal(elements.get('variant-delivery').hidden, variant === 'brown');
    assert.equal(elements.get('hero-microcopy').textContent, variant === 'brown' ? 'Vyprodáno' : 'Doručení za 3–5 pracovních dnů od obdržení objednávky');
    for (const status of stockLabels) {
      assert.equal(status.textContent, label);
      assert.equal(status.hidden, false);
    }
  }
  language = 'en'; colour = 'white'; shop.render();
  for (const link of links) assert.equal(link.getAttribute('href'), '/order?variant=white');
  assert.equal(elements.get('film-title').textContent, 'Straight out of the camera');
  assert.equal(stockLabels[0].textContent, '5 in stock');
  assert.equal(elements.get('stock-banner').textContent, '19 in stock · Delivery in 3–5 working days from receipt of your order');
  assert.equal(elements.get('variant-delivery').textContent, 'Delivery in 3–5 working days from receipt of your order');
  assert.equal(elements.get('hero-microcopy').textContent, 'Delivery in 3–5 working days from receipt of your order');
});

test('privacy page uses the requested or saved language even when browser storage is unavailable', () => {
  const script = readFileSync(new URL('../public/privacy.js', import.meta.url), 'utf8');
  for (const [search, stored, blocked, expected] of [
    ['?lang=en', 'cz', false, 'en'],
    ['?lang=cz', 'en', false, 'cz'],
    ['', 'en', false, 'en'],
    ['?lang=unknown', 'unknown', false, 'cz'],
    ['?lang=en', null, true, 'en'],
  ]) {
    const languages = ['cz', 'en'];
    const articles = languages.map(language => Object.assign(new Element(`privacy-${language}`), { dataset: { policyLanguage: language } }));
    const links = languages.map(language => Object.assign(new Element(language), { dataset: { policyLocale: language } }));
    const backLink = new Element('privacy-back-link');
    const document = {
      documentElement: new Element('html'),
      getElementById: () => backLink,
      querySelectorAll: selector => selector === '[data-policy-language]' ? articles : links,
    };
    const storage = new Map([['digishot_lang', stored], ['digishot_theme', 'dark']]);
    vm.runInNewContext(script, {
      document, URLSearchParams,
      window: { location: { search } },
      localStorage: {
        getItem(key) { if (blocked) throw new Error('Storage unavailable'); return storage.get(key); },
        setItem(key, value) { if (blocked) throw new Error('Storage unavailable'); storage.set(key, value); },
      },
    });
    assert.equal(document.documentElement.lang, expected === 'en' ? 'en' : 'cs');
    assert.match(document.title, expected === 'en' ? /Privacy Policy/ : /Zásady ochrany/);
    assert.match(backLink.textContent, expected === 'en' ? /Back to/ : /Zpět na/);
    assert.deepEqual(articles.filter(article => !article.hidden).map(article => article.dataset.policyLanguage), [expected]);
    assert.equal(links.find(link => link.dataset.policyLocale === expected).getAttribute('aria-current'), 'true');
    if (!blocked) {
      assert.equal(storage.get('digishot_lang'), expected);
      assert.equal(document.documentElement.classList.contains('dark'), true);
    }
  }
});

// Responsive image assets and dynamic source selection.
{
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('fonts are local WOFF2 subsets with Czech support and versioned caching', () => {
  assert.doesNotMatch(html, /fonts\.(?:googleapis|gstatic)\.com/);
  const fontFaces = readFileSync(new URL('../src/fonts.css', import.meta.url), 'utf8');
  assert.match(fontFaces, /@font-face/);
  assert.match(fontFaces, /font-display: swap/);
  for (const match of fontFaces.matchAll(/url\(\/([^)]*\.woff2)\)/g)) {
    const path = match[1];
    const data = readFileSync(new URL(`../public/${path}`, import.meta.url));
    assert.equal(data.subarray(0, 4).toString(), 'wOF2');
    assert.ok(html.includes(`href="/${path}" as="font" type="font/woff2" crossorigin`));
  }
  assert.match(fontFaces, /unicode-range: U\+0100-/);
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(headers.includes('/assets/fonts/*.woff2\n  Cache-Control: public, max-age=31536000, immutable'));
  for (const family of ['plus-jakarta-sans', 'jetbrains-mono']) {
    assert.ok(fontFaces.includes(`url(/assets/fonts/${family}-`));
    assert.match(readFileSync(new URL(`../public/assets/fonts/${family}-OFL.txt`, import.meta.url), 'utf8'), /SIL OPEN FONT LICENSE/);
  }
});

test('inline critical styles stay in sync with source and full CSS has a no-script fallback', async () => {
  for (const page of ['index.html', 'privacy.html', 'terms.html']) {
    const markup = readFileSync(new URL(`../public/${page}`, import.meta.url), 'utf8');
    const inline = markup.match(/<style id="critical-styles">([\s\S]*?)<\/style>/)?.[1];
    assert.ok(inline?.length > 0);
    const regenerated = await generateCriticalCss({
      html: markup,
      styles: readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8'),
      fonts: readFileSync(new URL('../src/fonts.css', import.meta.url), 'utf8'),
    });
    assert.equal(inline, regenerated);
    if (page === 'index.html') assert.ok(inline.includes('.min-h-screen{'));
    assert.ok(inline.includes('.overflow-hidden{overflow:hidden}'));
    const withJavaScript = markup.replace(/<noscript>[\s\S]*?<\/noscript>/g, '');
    assert.doesNotMatch(withJavaScript, /<link\b[^>]*\brel="stylesheet"/);
    assert.match(markup, /<link id="deferred-styles" rel="preload" href="\/?styles\.min\.css" as="style">/);
    assert.match(markup, /<script src="\/?styles\.js" defer><\/script>/);
    assert.doesNotMatch(markup, /\son(?:load|click|error)\s*=/i);
    assert.match(markup, /<noscript><link rel="stylesheet" href="\/?styles\.min\.css"><\/noscript>/);
  }
});

test('every responsive candidate exists and preserves its original image basename', () => {
  assert.equal(Object.keys(manifest).length, 13);
  for (const [key, asset] of Object.entries(manifest)) {
    assert.ok(asset.webp.includes(asset.src));
    for (const format of ['avif', 'webp']) {
      const widths = [];
      for (const candidate of asset[format].split(', ')) {
        const [path, descriptor] = candidate.split(' ');
        assert.match(descriptor, /^\d+w$/);
        const width = Number(descriptor.slice(0, -1));
        let expected;
        if (key.startsWith('camera-')) {
          expected = `assets/cameras/${width === 928 ? '' : `${width}/`}${key}.${format}`;
        } else {
          const stem = key.split('-')[0];
          const directory = key.endsWith('-card') ? `thumbnails/${width}/` : width === 1600 ? '' : `${width}/`;
          expected = `assets/gallery/${directory}${stem}.${format}`;
        }
        assert.equal(path, expected);
        const bytes = readFileSync(new URL(`../public/${path}`, import.meta.url));
        assert.equal(bytes.subarray(format === 'webp' ? 8 : 4, 12).toString().slice(0, 4), format === 'webp' ? 'WEBP' : 'ftyp');
        widths.push(width);
      }
      assert.deepEqual(widths, [...widths].sort((a, b) => a - b));
      assert.equal(widths.at(-1), asset.width);
    }
  }
});

test('static pictures match the dynamic manifest and lightbox files are deferred', () => {
  const pictures = [...html.matchAll(/<picture data-image="([^"]+)"[^>]*>([\s\S]*?)<\/picture>/g)];
  assert.equal(pictures.length, 5);
  for (const [, key, picture] of pictures) {
    const asset = manifest[key];
    assert.ok(picture.includes(`type="image/avif" srcset="${asset.avif}"`));
    assert.ok(picture.includes(`type="image/webp" srcset="${asset.webp}"`));
    assert.ok(picture.includes(`src="${asset.src}"`));
    assert.match(picture, /loading="lazy"/);
    assert.match(picture, /decoding="async"/);
    assert.ok(picture.includes(`width="${asset.width}" height="${asset.height}"`));
  }
  assert.doesNotMatch(html, /assets\/(?:gallery\/shot\d\.JPG|cameras\/camera-[a-z]+\.png)/);
  assert.doesNotMatch(html.match(/<img id="lightbox-img"[^>]*>/)[0], /\bsrc(?:set)?=/);
  for (let shot = 1; shot <= 4; shot++) {
    assert.ok(html.includes(`data-img="shot${shot}-lightbox"`));
  }
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  for (const directory of ['cameras', 'gallery']) {
    assert.ok(headers.includes(`/assets/${directory}/*\n  Cache-Control: public, max-age=0, must-revalidate`));
  }
  assert.doesNotMatch(html + controller, /assets\/optimized\//);
});

test('switching an image replaces both formats, responsive candidates and dimensions', () => {
  const sources = [{ type: 'image/avif' }, { type: 'image/webp' }];
  const picture = { dataset: {}, querySelectorAll: () => sources };
  const image = { closest: () => picture };
  for (const key of ['camera-purple', 'camera-black', 'camera-pink', 'shot2-lightbox', 'shot4-lightbox']) {
    setResponsiveImage(image, key);
    assert.equal(picture.dataset.image, key);
    assert.equal(sources[0].srcset, manifest[key].avif);
    assert.equal(sources[1].srcset, manifest[key].webp);
    assert.equal(image.srcset, manifest[key].webp);
    assert.equal(image.src, manifest[key].src);
    assert.equal(image.sizes, manifest[key].sizes);
    assert.equal(image.width, manifest[key].width);
    assert.equal(image.height, manifest[key].height);
  }
  assert.equal(VARIANTS.blush.image, 'camera-pink');
});

}
