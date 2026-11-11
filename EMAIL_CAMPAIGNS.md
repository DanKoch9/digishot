# Marketing email studio

Branch: `email-sending`. Open `https://admin.trydigishot.com/email` after deploying this branch and configuring the hostname below. Locally use `http://localhost:8787/email`.

This uses **Resend Broadcasts**, separately from Cloudflare's transactional signup confirmations. Resend manages unsubscribe links, suppression and delivery. Preparation snapshots all current `waitlist_signups` addresses into D1, preserves existing Resend opt-outs, and creates a dedicated segment for this campaign only. Later signups are included in the next campaign.

All campaigns and test emails use `DigiShot <jan.michalek@trydigishot.com>` as the fixed sender.

## Setup

1. Create a Resend account, verify `trydigishot.com` as a sending domain, and enable marketing/Broadcasts with enough contact and sending capacity. Create a full-access API key (contacts, segments and broadcasts are needed).
2. Configure Worker secrets: `RESEND_API_KEY` and `EMAIL_ADMIN_TOKEN`. Generate the admin token with at least 32 random bytes. Keep both out of Git. Use separate secrets/accounts for any non-production environment; preview must never share production marketing contacts.
3. Apply `migrations/0003_email_campaigns.sql` to the target D1 database before using the studio. Fresh databases created with `schema.sql` already include these tables.
4. Configure a Cloudflare Access **self-hosted application** for the entire `admin.trydigishot.com` hostname, with no path restriction. Attach an Allow policy limited to your approved admin identities. Covering only `/email` would leave `/api/admin/emails` and its subpaths outside Access. Use hostname-level protection so the public DigiShot website stays public.
5. In the existing `digishot` Worker's **Settings → Domains & Routes**, add the Custom Domain `admin.trydigishot.com`. Cloudflare creates DNS and a certificate automatically. Keep the existing website domains/routes. Domains are currently managed in the dashboard, so this change does not add an incomplete `routes` list to Wrangler that could replace them.
6. Deploy the branch to production when ready. Verify that a signed-out visit to `/email` and `/api/admin/emails` on the admin hostname requires Access login. Verify that an allowed admin can load the page and connect with the admin token. No provider credentials, hostname changes or Access policies are applied by this source change.

Cloudflare references: [Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/), [Protect a hostname with Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/#protect-a-specific-hostname-custom-domain-or-path).

## Use

Enter the admin token, subject, HTML and plain text alternative. Preview HTML and send a test to an address you control. Tests send real email through Resend; the unsubscribe link is a placeholder in tests.

Choose **Prepare campaign**. Keep the tab open while batches sync. If interrupted, reconnect and choose **Resume preparation** on that campaign. Content and recipients are frozen on creation; edits require a new campaign. Preparation never sends a broadcast. Send the ready campaign after checking its subject and counts; the send button asks for final confirmation. Bulk sending is allowed only when `ENVIRONMENT=production`. Local development can prepare and send tests if separately configured; remote preview hostnames cannot access admin pages or APIs.

Resend rechecks subscription/suppression status at delivery, so the submitted count may differ from actual delivery. View final delivery, bounce and complaint results in Resend. New contacts are imported as subscribed; this tool assumes the waitlist addresses are eligible for the announcements you send. Existing unsubscribed contacts are never resubscribed.

The admin token stays in tab memory. The API requires it on every request and requires same-origin POSTs. In production, the composer and its API only accept `https://admin.trydigishot.com`; the public site, `workers.dev` and previews cannot expose alternate admin routes around hostname-based Access. The old public `/admin/email` and `/admin/email.html` URLs return 404. Local development is restricted to loopback hosts. Access protects the page and its supporting requests at the edge; the admin token remains an additional check in the Worker. HTML previews run in an iframe without script/same-origin permissions, with network access restricted to HTTPS images. Do not share the token or paste it into the HTML.

Send transitions atomically from `ready` to `sending`, preventing concurrent/double submissions. A timeout or provider/database error becomes `uncertain`; a Worker termination can leave `sending`. Neither status can be sent again through the studio. Inspect the recorded Resend broadcast before resolving manually; never create a replacement blindly. `submitted` means accepted by the provider, not delivered to every inbox.

Preparation errors can be resumed. A lost response can leave an unused segment or draft in Resend, but cannot cause a broadcast to be sent. Archive/delete unused provider drafts and segments manually when no longer needed. Campaign history and snapshots stay in D1; the studio shows the latest 20 campaigns. Large audiences take time because synchronization respects Resend's default API request rate; concurrent users or other apps sharing the same account may still hit its rate limit.

API references: [Broadcasts](https://resend.com/docs/api-reference/broadcasts/create-broadcast), [Contacts](https://resend.com/docs/api-reference/contacts/create-contact), [Unsubscribes](https://resend.com/docs/dashboard/broadcasts/unsubscribe).
