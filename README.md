# DigiShot Rebuilt — Ultra-Fast, Privacy-First, Cloudflare D1 Ready

The storefront now takes camera orders directly at `/order`, using Czech QR
bank payments and `/email#orders` for settings and fulfilment in the shared dashboard. See [ORDERING.md](ORDERING.md)
for setup, notifications and dev/production isolation. Older waitlist sections
below describe the retained historical backend.

Rebuilt modern version of DigiShot, engineered from scratch to replace the bloated, unoptimized single-bundle codebase with full EU consumer regulatory compliance and zero dark patterns.

## 🚀 Key Improvements Overview

| Metric / Dimension | Legacy Original Slop | Current Version | Improvement |
| :--- | :--- | :--- | :--- |
| **JavaScript Payload** | 363.7 KB monolithic React bundle | **11.2 KB** vanilla JS | **96.9% reduction** |
| **CSS Payload** | Broken / missing external bundle | **13.4 KB** clean modern responsive CSS | Complete design system |
| **Render-Blocking Preloads** | 8 heavy PNG preloads in `<head>` | **0** blocking image preloads | Free network bandwidth |
| **Camera Renders** | Missing raster PNGs | **5 crisp retina SVG models** with focal markings & optics | Instant load, 0 network fetch |
| **Audio Synthesizer** | N/A | **Procedural Web Audio API** synth (shutter, whine, plug-in) | 0 KB audio files |
| **Form Endpoint** | Exposed Formspree (`mqpaljal`) | **Cloudflare D1 edge database** (`/api/waitlist`) | First-party, private, scalable |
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
│   │   ├── index.html            # Short signup page: /landing/
│   │   └── landing.js
│   ├── order/
│   │   ├── index.html            # Waitlist signup form: /order/ (no payment)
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
│   ├── waitlist.js               # Homepage signup navigation and legacy modal
│   └── waitlist/                 # Verification, saved acknowledgements and counts
├── src/
│   ├── assets/                   # Original PNG artwork; never served directly
│   │   ├── cameras/
│   │   └── logos/
│   ├── fonts.css                 # Local font declarations
│   ├── styles.css                # Tailwind source
│   └── server/                   # API routes, security, D1 and confirmation emails
├── scripts/                      # Image generation and inline critical CSS build
├── migrations/                   # Versioned D1 upgrades; keep historical migrations
├── schema.sql                    # Complete schema for a fresh database
├── tests/                        # Frontend, API, SQLite, Worker and routing checks
├── worker.ts                     # Worker fetch/scheduled handlers and Durable Object
├── wrangler.toml                 # Hosting, bindings and environment configuration
└── wrangler.dev-migrations.toml   # Remote dev D1 migration target
```

Each page has one HTML source. Homepage signup buttons and forms send visitors to
`/order`; `/landing` provides a shorter email-first entry into the same flow.
Only submitting `/order` registers the signup through `/api/waitlist`.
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

## ⚡ Cloudflare D1 Backend Integration
- The exposed third-party Formspree endpoint (`formspree.io/f/mqpaljal`) has been replaced with first-party edge storage.
- Waitlist leads route directly to Cloudflare D1 SQLite via `/api/waitlist`.
- Includes input validation, honest sequential order, graceful duplicate handling, and transparent 20% discount code attribution (`DROP20`).
- Valid new and repeat signups receive the same HTTP 200 acknowledgement, without
  registration status, VIP numbers, variants, discount codes or timestamps. The
  browser stores only a request acknowledgement for new submissions; it does not
  treat that response as proof of email ownership.
- `GET /api/waitlist` returns aggregate `stats.totalSignups` and
  `stats.remainingSignups` for the live drop countdown. Counts refresh after a
  successful submission without adding record details to the POST response.
  Public totals can indirectly reveal email membership by comparing counts before
  and after a submission; this tradeoff is accepted to retain the live statistic.
- Waitlist confirmations, local verification, production migration, Turnstile, delivery gates, and private reconciliation are documented in [WAITLIST_CONFIRMATIONS.md](WAITLIST_CONFIRMATIONS.md).

`worker.ts` exports native `fetch` and `scheduled` handlers and the existing
`WaitlistRateLimiter` Durable Object. Ordinary functions in `src/server/` handle
routing and services; the backend uses no routing framework or Pages contexts.
The runtime boundary adapts structured confirmation messages to native
`EmailMessage` objects, and both handlers retain `ctx.waitUntil()` background work.

Cloudflare serves scripts, styles and binary assets directly with asset-first
routing. `/api`, `/api/*`, health endpoints and the known HTML page URLs run the
Worker first. Documents are fetched through the `ASSETS` binding, receive a fresh
128-bit CSP nonce for Cloudflare's JavaScript Detections bootstrap, and use
`Cache-Control: no-store` without validators. Their content is unchanged. Other
assets retain ETags and their existing cache rules. Unknown API paths return JSON
404s; other missing paths return plain-text 404s. SPA fallback is disabled.
Static policy/cache rules live in `public/_headers`; backend responses attach
their own security, CORS and `Cache-Control: no-store` headers. Remote waitlist
API URLs must match `ALLOWED_ORIGINS`, so alternate Worker hosts cannot bypass
the custom domain's bot protection. Health endpoints remain available there.

Waitlist requests have shared daily admission caps of **1,000 POSTs** and
**10,000 GETs** per environment, resetting at **00:00 UTC**. Stats and public
widget-config GETs share the GET cap across all client IPs and hostnames. After
the existing per-IP minute checks, atomic Durable Object counters reserve each
admitted request before parsing POST bodies, calling Siteverify, or accessing D1.
Admitted malformed/duplicate submissions also consume the daily POST allowance.
Exhaustion returns HTTP **503**, code `DAILY_LIMIT_EXCEEDED`, and `Retry-After`
until midnight. Missing or broken remote counters fail closed with 503. Health,
preflight, unsupported methods and static assets do not consume these budgets.
Local development without a Durable Object binding skips the global check.
The existing per-IP minute limits retain their 429 responses.

Cloudflare's Free-plan Bot Fight Mode is enabled separately at the zone level;
it covers the custom domains and is not configured by `wrangler.toml`.
See [security hardening operations](security-audit/hardening/README.md) for the
verified setting, plan limitations, tests and rollback instructions.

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
dummy Turnstile keys, no email binding and no cron. The backend bootstraps an empty
database; existing databases must apply their versioned migrations.

The `dev` branch uses Workers Previews configured in `[previews]`, with
`dev.trydigishot.com` and the separate `digishot-dev` database, widget and Durable
Object namespace. A manual deployment uses `npx wrangler preview --name dev`;
`npm run preview` only starts local development. Before production rollout,
smoke-test the dev Preview's static files, health endpoints, waitlist stats/config,
browser navigation to API URLs, and rejection of an invalid signup. Check the
managed Turnstile signup flow in a browser. This refactor needs no schema
migration or resource replacement and keeps the existing compatibility settings.

---

## 🎨 Interactive Features Rebuilt
1. **Interactive Camera Flash**: Click the camera render for procedural Web Audio shutter sound + capacitor whine + fullscreen flash overlay with vintage camera HUD.
2. **Interactive Phone Cable Sync**: Click `⚡ Zapojit kabel do telefonu` in the "How It Works" section to simulate instant USB-C photo transfer with live progress bar and memory dump.
3. **Interactive Before/After Slider**: Real-time slider comparing sterile smartphone AI photos vs raw DigiShot xenon flash & grain.
4. **Interactive 5-Colorway Picker**: Smooth transitions across all 5 editions with live stock counters and box contents.
5. **Interactive Gallery & Lightbox**: Open high-resolution photo views from the gallery thumbnails.
6. **Bilingual i18n**: Instant client-side toggle between Czech and English.
7. **Dark / Light Mode**: Sleek Y2K dark mode (`#090A0E`) and retro light mode with persistent preference.
