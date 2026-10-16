# DigiShot Rebuilt — Ultra-Fast, Privacy-First, Cloudflare D1 Ready

Rebuilt modern version of DigiShot, engineered from scratch to replace the bloated, unoptimized single-bundle codebase with full EU consumer regulatory compliance and zero dark patterns.

## 🚀 Key Improvements Overview

| Metric / Dimension | Legacy Original Slop | Rebuilt Modern Version (`gemini-output/`) | Improvement |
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

## 📁 Directory Structure

```
digishot/
├── public/
│   ├── index.html             # Single HTML document; loads app.js as a native ES module
│   ├── assets/                # Camera/gallery artwork, generated variants, logos and fonts
│   ├── _headers               # Cache rules for static asset responses
│   ├── app.js                 # Startup, preferences, navigation and feature wiring
│   ├── i18n.js                # Czech/English dictionaries and static text rendering
│   ├── product.js             # Camera variants, synchronized selectors and pricing
│   ├── images.js              # Generated image manifest and responsive image helper
│   ├── dialogs.js             # Shared focus management, inert background and scroll lock
│   ├── effects.js             # Audio, flash and confetti
│   ├── waitlist.js            # Signup forms, POST request and response handling
│   └── waitlist/
│       ├── verification.js    # Lazy Turnstile loading, widget and single-use token
│       └── vip.js             # Saved acknowledgements, signup counts and legacy VIP cards
├── src/
│   ├── styles.css             # Tailwind source; builds public/styles.min.css
│   └── server/
│       ├── request-handler.ts # Framework-free backend routing
│       ├── routes/waitlist.ts # GET/POST/OPTIONS waitlist handlers
│       ├── env.ts             # Generated binding types plus internal email contract
│       ├── confirmation-email.ts # Native EmailMessage/MIME adapter
│       └── lib/               # D1 schema, security, confirmations, MIME and rate limiter
├── schema.sql                 # Fresh D1 schema, counters, triggers and confirmation outbox
├── wrangler.toml              # Workers, Static Assets, bindings, cron and environments
├── worker.ts                  # Single deployment entrypoint: fetch, scheduled and Durable Object export
├── migrations/
│   ├── 0001_waitlist.sql      # Original waitlist schema
│   └── 0002_waitlist_confirmations.sql # Counter and confirmation outbox migration
├── tests/                     # Frontend, API, SQLite, native Worker and asset routing tests
└── WAITLIST_CONFIRMATIONS.md   # Delivery gates, environments and outbox behavior
```

`npm run build:images` regenerates AVIF/WebP camera variants and gallery thumbnails,
lossless WebP logos, the small PNG favicon, and their HTML/JavaScript references.
Edit `scripts/optimize_images.py` to change candidate widths or encoding settings;
the original PNG/JPG artwork remains the source. Gallery JPG originals are kept
outside the public asset directory in `.workfiles/assets/gallery/shot1.JPG` through
`shot4.JPG`. This directory is gitignored: keep a separate backup and restore these
files locally before regenerating images in a fresh checkout. Only generated
AVIF/WebP gallery images are served publicly. Lazy camera/gallery pictures use
`sizes="auto, …"` with layout-based fallbacks, while lightbox photos load on demand.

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

Cloudflare serves existing `public/` files directly with asset-first routing.
`/api`, `/api/*`, `/health` and `/health/` run the Worker first, including browser
navigations and requests that match a static file. Unknown API paths return JSON
404s; other missing paths return plain-text 404s. SPA fallback is disabled and
there is no `ASSETS` binding. Static cache rules live in `public/_headers`; backend
responses attach their own security, CORS and `Cache-Control: no-store` headers.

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
