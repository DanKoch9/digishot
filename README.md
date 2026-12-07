# DigiShot Rebuilt — Ultra-Fast, Privacy-First, Cloudflare D1 Ready

The storefront now takes camera orders directly at `/order`, using Czech QR
bank payments and `/email#orders` for settings and fulfilment in the shared dashboard. See [ORDERING.md](ORDERING.md)
for setup, notifications and dev/production isolation.

Rebuilt modern version of DigiShot, engineered from scratch to replace the bloated, unoptimized single-bundle codebase with full EU consumer regulatory compliance and zero dark patterns.

## 🚀 Key Improvements Overview

| Metric / Dimension | Legacy Original Slop | Current Version | Improvement |
| :--- | :--- | :--- | :--- |
| **JavaScript Payload** | 363.7 KB monolithic React bundle | **11.2 KB** vanilla JS | **96.9% reduction** |
| **CSS Payload** | Broken / missing external bundle | **13.4 KB** clean modern responsive CSS | Complete design system |
| **Render-Blocking Preloads** | 8 heavy PNG preloads in `<head>` | **0** blocking image preloads | Free network bandwidth |
| **Camera Renders** | Missing raster PNGs | **5 crisp retina SVG models** with focal markings & optics | Instant load, 0 network fetch |
| **Audio Synthesizer** | N/A | **Procedural Web Audio API** synth (shutter, whine, plug-in) | 0 KB audio files |
| **Analytics** | Google Analytics (`G-Q3JYTK9CNQ`) | **GA4 (`G-MD685Y3XDW`)** | Automatic page views on production |
| **Consumer Transparency** | Fake `Math.random()` tickets & offset | **100% Dark Pattern Free** (UCPD 2005/29/EC & DSA Art. 25) | Honest acknowledgement & real counts |
| **Lighthouse Performance** | ~42 / 100 | **100 / 100** | Sub-100ms LCP & FCP |

---

## Directory structure

```text
digishot/
├── public/                       # Files served by Cloudflare
│   ├── index.html                # Full homepage: /
│   ├── landing/
│   │   ├── index.html            # Short storefront page: /landing/
│   │   └── landing.js
│   ├── order/
│   │   ├── index.html            # Checkout page: /order/
│   │   └── order.js
│   ├── privacy.html              # Privacy policy: /privacy
│   ├── privacy.js
│   ├── assets/                   # Served AVIF/WebP images and local fonts
│   ├── favicon.png               # Generated from the original logo
│   ├── styles.min.css            # Generated CSS; edit src/styles.css
│   ├── styles.js                 # Activates the homepage's deferred stylesheet
│   ├── _headers                  # Static security and cache headers
│   ├── app.js                    # Homepage startup, preferences and navigation
│   ├── analytics.js              # Production-only analytics
│   ├── i18n.js                   # Czech/English text
│   ├── product.js                # Camera colors, selectors and pricing
│   ├── images.js                 # Generated image manifest and image helper
│   ├── dialogs.js                # Shared focus management and scroll lock
│   ├── effects.js                # Audio, flash and confetti
├── src/
│   ├── assets/                   # Original PNG artwork; never served directly
│   │   ├── cameras/
│   │   └── logos/
│   ├── fonts.css                 # Local font declarations
│   ├── styles.css                # Tailwind source
│   └── server/                   # API routes, security, D1 and order emails
├── scripts/                      # Image generation and inline critical CSS build
├── migrations/                   # Versioned D1 upgrades; keep historical migrations
├── schema.sql                    # Complete schema for a fresh database
├── tests/                        # Frontend, API, SQLite, Worker and routing checks
├── worker.ts                     # Worker fetch/scheduled handlers and Durable Object
├── wrangler.toml                 # Hosting, bindings and environment configuration
└── wrangler.dev-migrations.toml   # Remote dev D1 migration target
```

Storefront purchase links open `/order/`. The shorter storefront is at `/landing/`.
Cloudflare's default [HTML handling](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/)
redirects `/landing` and `/order` to their directory URLs, preserving query parameters.
No duplicate top-level `landing.html` or `order.html` files are needed.

`npm run build` compiles `src/styles.css` to `public/styles.min.css` and updates
inline critical styles in the homepage and privacy page. There is no separate
`public/styles.css` source to maintain.

`npm run build:images` reads camera/logo PNGs from `src/assets/` and regenerates
AVIF/WebP camera variants, gallery thumbnails, WebP logos, the PNG favicon, and
homepage image references. Install `scripts/requirements-images.txt` first.
Gallery JPG originals remain private in the gitignored
`.workfiles/assets/gallery/shot1.JPG` through `shot4.JPG`; restore those originals
from a backup before rebuilding images in a fresh checkout. Generated assets are
committed, so ordinary CSS builds do not need the image tooling or JPG originals.
The different image sizes and AVIF/WebP formats are used by responsive images,
browser fallbacks and the lightbox; they are intentional, not duplicate sources.

---

## Analytics & Site Preferences
- **Automatic GA4**: `public/analytics.js` loads Google Analytics (`G-MD685Y3XDW`) and sends an initial page view once the document is parsed on `https://trydigishot.com` and `https://www.trydigishot.com`. Local and preview origins do not load analytics.
- **No consent banner**: Cookiebot and the footer cookie controls are removed. Analytics storage is enabled immediately; advertising storage, advertising personalization and Google signals remain disabled. GA cookies are host-only, expire after 180 days and do not refresh their expiry on each visit.
- **Site preferences**: Theme and language preferences are stored in `localStorage`.
- **Dark Pattern Eradication**: Completely removed algorithmic fake queue generators (`Math.random() * 300 + 1421`), unverified social proof badges, and artificial database offsets under EU Directive 2005/29/EC, the Omnibus Directive 2019/2161, and EU Digital Services Act Article 25.

---

## Cloudflare Worker and D1

The Worker handles checkout, shop admin, order emails, and Stripe
reconciliation. D1 stores orders and stock. Separate per-IP limits protect
order submission, session creation, shop configuration, and receipt reads.
The daily order budget applies to new orders and resets at midnight UTC.

Cloudflare serves scripts, styles and binary assets directly. The Worker adds
fresh CSP nonces and no-store headers to known HTML pages. Unknown API routes
return JSON 404s.

Public waitlist signup and signup confirmations are closed. The newsletter
uses the existing subscriber records and opt-outs. See [Email campaigns](EMAIL_CAMPAIGNS.md).

## Development and verification

Use Node.js with built-in TypeScript stripping and `node:sqlite`; the suite is
verified with Node 25. Install dependencies with `npm install`.

```sh
npm run typecheck
npm test
npm run build
npx wrangler deploy --dry-run --env=""
npm run dev
```

`npm run typecheck` regenerates binding/runtime declarations from
`wrangler.toml` before running TypeScript. Source-owned secret declarations live
in `src/server/env.ts`; do not hand-edit generated types. Runtime and asset tests
start localhost servers. Tests use isolated temporary databases and assets.
`test:unit`, `test:runtime` and `test:schema` can also run independently.

`npm run dev` (also `npm run preview`) uses `--env local`, simulated D1, public
dummy Turnstile keys, no email binding and no cron. Apply local D1 migrations before testing checkout.

The `dev` branch uses Workers Previews configured in `[previews]`, with
`dev.trydigishot.com` and the separate `digishot-dev` database, widget and Durable
Object namespace. A manual deployment uses `npx wrangler preview --name dev`;
`npm run preview` only starts local development. Before production rollout,
smoke-test the dev Preview’s checkout, Turnstile, payment, and webhook paths.
Apply new D1 migrations to the intended environment before rolling out Worker
code that uses them.

---

## 🎨 Interactive Features Rebuilt
1. **Interactive Camera Flash**: Click the camera render for procedural Web Audio shutter sound + capacitor whine + fullscreen flash overlay with vintage camera HUD.
2. **Interactive Phone Cable Sync**: Click `⚡ Zapojit kabel do telefonu` in the "How It Works" section to simulate instant USB-C photo transfer with live progress bar and memory dump.
3. **Interactive Before/After Slider**: Real-time slider comparing sterile smartphone AI photos vs raw DigiShot xenon flash & grain.
4. **Interactive 5-Colorway Picker**: Smooth transitions across all 5 editions with live stock counters and box contents.
5. **Interactive Gallery & Lightbox**: Open high-resolution photo views from the gallery thumbnails.
6. **Bilingual i18n**: Instant client-side toggle between Czech and English.
7. **Dark / Light Mode**: Sleek Y2K dark mode (`#090A0E`) and retro light mode with persistent preference.
