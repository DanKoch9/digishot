# Cloudflare email studio

Branch: `dev`. Production: `https://admin.trydigishot.com/email`. Development: `https://dev.admin.trydigishot.com/email`.

All email uses the existing Cloudflare `EMAIL` binding, with sender and reply-to `jan.michalek@trydigishot.com`. No external provider or API key is needed. The sender domain must be enabled in Cloudflare Email Sending.

Cloudflare currently documents Email Sending as **transactional email only**, including when sending to multiple recipients. See the [Cloudflare FAQ](https://developers.cloudflare.com/email-service/reference/faq/). The provider change does not expand what Cloudflare permits sending.

## Access and setup

Both admin hostnames are protected by Cloudflare Access applications with the existing owner-only policy. Each environment also requires `EMAIL_ADMIN_TOKEN` in Cloudflare secret storage; the owner-only local copy is in the Git-ignored `.env.email-admin` file. Secrets are not committed to GitHub. Enter the key once after Access login. A successful connection saves it in localStorage for this origin and reconnects on future visits. Only **Wipe key** removes it; failed login attempts and network errors retain it. Wiping also aborts requests, clears displayed campaign data and disconnects other open tabs. Browser storage restrictions fall back to tab memory with a visible notice.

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

Before the first dev rollout, apply migrations with `npx wrangler d1 migrations apply DB --remote --config wrangler.dev-migrations.toml`. Configure the Preview's `EMAIL_ADMIN_TOKEN` separately in Cloudflare (dashboard, API or `npx wrangler preview secret bulk .env.email-admin --name dev`). This configures the secret without putting it in Git; GitHub builds preserve the Preview's secrets. The local file must contain only `EMAIL_ADMIN_TOKEN`. Production and preview secrets are independent even when an owner explicitly chooses the same key value. Configuring the UI, applying migrations and deploying code do not send campaigns; only an explicit launch or test request sends email.

The Cloudflare replacement was deployed on 2026-11-11 as version `ff12d1c5-bb89-4d75-8c6d-eee30af0fd88`. Migration 0004 is applied, and the dedicated public unsubscribe route is configured. No campaign or test email was sent during this rollout.
