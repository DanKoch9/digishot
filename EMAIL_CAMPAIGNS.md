# Cloudflare email studio

Branch: `dev`. Production: `https://admin.trydigishot.com/email`. Development: `https://dev.admin.trydigishot.com/email`.

All email uses the existing Cloudflare `EMAIL` binding, with sender and reply-to `jan.michalek@trydigishot.com`. No external provider or API key is needed. The sender domain must be enabled in Cloudflare Email Sending.

Cloudflare currently documents Email Sending as **transactional email only**, including when sending to multiple recipients. See the [Cloudflare FAQ](https://developers.cloudflare.com/email-service/reference/faq/). The provider change does not expand what Cloudflare permits sending.

The public waitlist is closed. Campaign drafts still use the existing subscriber records and opt-outs.

## Access and setup

Both admin hostnames remain behind the existing owner-only Cloudflare Access policies. After Access login, enter the environment's dashboard password. Production's `EMAIL_ADMIN_TOKEN` and preview/local's `EMAIL_ADMIN_TOKEN_DEV` now hold **PBKDF2-HMAC-SHA-256 password hashes**, never raw passwords or reusable API keys. There is no fallback between environments.

Generate each hash with `npm run admin:password`. The command hides password input, asks for confirmation, creates a random 16-byte salt, and uses 600,000 iterations with a 32-byte derived key. Choose different passwords for production and dev. The exact secret format is `pbkdf2-sha256:<iterations>:<salt in lowercase hex>:<32-byte digest in lowercase hex>`; supported iteration counts are 600,000–1,000,000 and salts are 16–32 bytes. Treat the encoded verifier as sensitive configuration. Keep local copies in the Git-ignored `.env.email-admin` and `.env.email-admin.dev` files, with only the matching secret name in each.

The browser sends the password once over HTTPS to `POST /api/admin/auth/login`. Passwords and session tokens are never saved in localStorage or sessionStorage; old stored keys are deleted on load. The server issues an opaque random cookie with `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, no Domain, and an eight-hour absolute expiry. The cookie name uses the `__Host-` prefix remotely; local loopback uses a separate non-Secure cookie name for HTTP development. D1 stores only the session token's SHA-256 digest, environment, origin, credential fingerprint and expiry. Password-hash rotation invalidates existing sessions immediately; **Sign out** deletes the current server session and clears displayed data in other open tabs. If browser storage is blocked, other tabs clear their data on the next server request.

Password verification runs only inside the `AdminAuthenticator` SQLite Durable Object, so it uses the DO CPU budget rather than the Free request Worker's 10 ms budget. PBKDF2-specific StableLib modules avoid the native Workers PBKDF2 iteration ceiling while retaining the full work factor. Persistent caps allow at most five verifications per minute and 100 per UTC day per environment, including failed passwords. The object keeps two small budget records and no timers or alarms. Ordinary admin API requests check the cheap session digest instead of redoing PBKDF2. Existing per-IP and shared minute limits also reject login attempts before parsing the body. This consumes DO and D1 free allowances; it is bounded, not zero-cost.

All login/logout requests and state-changing admin API requests require an exact same-origin `Origin`. Cross-site Fetch Metadata is rejected, responses are uncached, and bearer headers cannot authenticate admin requests. Cloudflare Access remains the outer authentication layer; do not expose admin paths with an Access bypass.

The `dev` Preview uses the existing `digishot-dev` D1 binding. The public development site remains `dev.trydigishot.com`; `dev.admin.trydigishot.com` is its admin workspace. Production credentials and data are not inherited into the Preview. Admin pages and APIs accept only their environment's exact HTTPS hostname (or loopback in local development). Public and workers.dev URLs reject admin access. Bulk sending is disabled in development; preview drafts can be prepared without sending.

Apply migrations `0003_email_campaigns.sql` and `0004_cloudflare_campaign_delivery.sql` to existing databases. Fresh `schema.sql` and backend bootstrap include the same tables. Production uses the existing one-minute scheduled handler. No existing waitlist row automatically becomes a campaign delivery.

The recipient-facing unsubscribe endpoint is `https://trydigishot.com/api/email/unsubscribe`. A dedicated Worker route sends this path to `digishot` even if the public website uses a different deployment. It is outside the protected admin hostname and only accepts unguessable, per-delivery tokens. Keep the existing public website and admin custom-domain mappings.

## Sending

Enter a subject, HTML and plain text alternative. The preview is sandboxed. **Send a test** sends a real message to exactly one entered address through the same Cloudflare binding. No test emails are sent automatically during deployment.

**Prepare campaign** freezes all current database addresses and the message content. It counts existing opt-outs and does not send. **Send** asks for explicit confirmation, then atomically queues one delivery per snapshotted recipient. Repeated clicks cannot enqueue the campaign twice. Only production can launch delivery; local/preview scheduled handlers do not send campaigns.

The scheduler considers at most ten due recipients per minute. The tab can be closed once the campaign is queued. Active sends refresh automatically every 15 seconds while the page is visible; manual refresh is always available when connected. Each message is addressed individually and includes a footer unsubscribe link plus one-click unsubscribe headers. Opt-outs are checked again immediately before delivery. GET links show confirmation without changing subscription state; POST opts out that address from future campaigns. Signup confirmations continue independently.

Campaigns show **processed / total**, **succeeded**, **failed**, **unknown**, and **success rate**. Processed includes sent, failed, uncertain and skipped deliveries; pending/in-flight recipients remain unprocessed. Skipped opt-outs appear separately. Success rate is `succeeded / (succeeded + failed + unknown)`, excluding pending recipients and skips; no attempts displays a dash rather than a misleading percentage. The total is the frozen audience, so drafts start at zero processed.

A `sent` recipient means Cloudflare returned a message ID, not that an inbox delivery was confirmed. Campaign `submitted` means all recipients reached a terminal state; review the displayed failed and uncertain counts. Documented rate-limit rejections are retried after one minute or one day, capped at five attempts. Unknown responses, timeouts, or stale claims are **uncertain** and are never automatically sent again. A database failure after provider acceptance is also protected against duplicate delivery.

Use Cloudflare delivery events and Worker logs to investigate uncertain outcomes before creating a replacement campaign. The database retains recipient status, provider message IDs and fixed error codes. Token values and email bodies are not logged by the processor.

## Deployment

Deploy code by pushing the verified `dev` branch to GitHub and using the connected Cloudflare Workers Builds preview deployment. Do not run a local Wrangler code deployment or publish `dev` to the production Worker. The existing `admin.trydigishot.com` custom domain already has previews enabled, which provides `dev.admin.trydigishot.com` automatically; keep this dashboard-managed mapping.

Before deploying password login, apply migration `0007_admin_sessions.sql` to each target D1 database. Existing databases must also have earlier migrations applied. Apply dev migrations with `npx wrangler d1 migrations apply DB --remote --config wrangler.dev-migrations.toml`. Configure the Preview's `EMAIL_ADMIN_TOKEN_DEV` separately in Cloudflare (dashboard, API or `npx wrangler preview secret bulk .env.email-admin.dev --name dev`). This configures the secret without putting it in Git; GitHub builds preserve the Preview's secrets. The dev file must contain only `EMAIL_ADMIN_TOKEN_DEV`; the production file must contain only `EMAIL_ADMIN_TOKEN`. Set `EMAIL_ADMIN_TOKEN_DEV` in `.dev.vars.local` for local development. Replace both old raw key values with independently generated password hashes as part of rollout; raw keys fail closed with HTTP 503. Configure the new preview secret before deploying this change; the legacy preview `EMAIL_ADMIN_TOKEN` is ignored and can be removed. The `ADMIN_AUTHENTICATOR` SQLite DO binding is configured separately in production, previews and local development. Configuring the UI, applying migrations and deploying code do not send campaigns; only an explicit launch or test request sends email.

The Cloudflare replacement was deployed on 2026-11-11 as version `ff12d1c5-bb89-4d75-8c6d-eee30af0fd88`. Migration 0004 is applied, and the dedicated public unsubscribe route is configured. No campaign or test email was sent during this rollout.
