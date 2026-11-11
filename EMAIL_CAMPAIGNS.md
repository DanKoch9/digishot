# Cloudflare email studio

Branch: `email-sending`. URL: `https://admin.trydigishot.com/email`.

All email uses the existing Cloudflare `EMAIL` binding, with sender and reply-to `jan.michalek@trydigishot.com`. No external provider or API key is needed. The sender domain must be enabled in Cloudflare Email Sending.

Cloudflare currently documents Email Sending as **transactional email only**, including when sending to multiple recipients. See the [Cloudflare FAQ](https://developers.cloudflare.com/email-service/reference/faq/). The provider change does not expand what Cloudflare permits sending.

## Access and setup

The entire admin hostname is protected by the **DigiShot Admin** Access application. Its current allow policy is limited to `dany.koch.9@gmail.com`. The production Worker also requires `EMAIL_ADMIN_TOKEN`; the owner-only local copy is in the Git-ignored `.env.email-admin` file. Enter that value in the studio after Access login. Public, workers.dev and remote preview hostnames reject the admin API. Loopback local development remains available at `/email`.

Apply migrations `0003_email_campaigns.sql` and `0004_cloudflare_campaign_delivery.sql` to existing databases. Fresh `schema.sql` and backend bootstrap include the same tables. Production uses the existing one-minute scheduled handler. No existing waitlist row automatically becomes a campaign delivery.

The recipient-facing unsubscribe endpoint is `https://trydigishot.com/api/email/unsubscribe`. A dedicated Worker route sends this path to `digishot` even if the public website uses a different deployment. It is outside the protected admin hostname and only accepts unguessable, per-delivery tokens. Keep the existing public website and admin custom-domain mappings.

## Sending

Enter a subject, HTML and plain text alternative. The preview is sandboxed. **Send a test** sends a real message to exactly one entered address through the same Cloudflare binding. No test emails are sent automatically during deployment.

**Prepare campaign** freezes all current database addresses and the message content. It counts existing opt-outs and does not send. **Send** asks for explicit confirmation, then atomically queues one delivery per snapshotted recipient. Repeated clicks cannot enqueue the campaign twice. Only production can launch delivery; local/preview scheduled handlers do not send campaigns.

The scheduler considers at most ten due recipients per minute. The tab can be closed once the campaign is queued. Refresh the campaign list to see accepted, failed and uncertain counts. Each message is addressed individually and includes a footer unsubscribe link plus one-click unsubscribe headers. Opt-outs are checked again immediately before delivery. GET links show confirmation without changing subscription state; POST opts out that address from future campaigns. Signup confirmations continue independently.

A `sent` recipient means Cloudflare returned a message ID, not that an inbox delivery was confirmed. Campaign `submitted` means all recipients reached a terminal state; review the displayed failed and uncertain counts. Documented rate-limit rejections are retried after one minute or one day, capped at five attempts. Unknown responses, timeouts, or stale claims are **uncertain** and are never automatically sent again. A database failure after provider acceptance is also protected against duplicate delivery.

Use Cloudflare delivery events and Worker logs to investigate uncertain outcomes before creating a replacement campaign. The database retains recipient status, provider message IDs and fixed error codes. Token values and email bodies are not logged by the processor.

## Deployment

Deploy the verified branch to the existing `digishot` Worker with `--keep-vars`. Existing secrets and website settings must remain. Apply the delivery migration before deploying code that uses its tables. Configuring the UI, applying migrations and deploying code do not send campaigns; only an explicit launch or test request sends email.

The Cloudflare replacement was deployed on 2026-11-11 as version `ff12d1c5-bb89-4d75-8c6d-eee30af0fd88`. Migration 0004 is applied, and the dedicated public unsubscribe route is configured. No campaign or test email was sent during this rollout.
