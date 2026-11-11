# Marketing email studio

Branch: `email-sending`. Open `/admin/email.html` after deploying this branch.

This uses **Resend Broadcasts**, separately from Cloudflare's transactional signup confirmations. Resend manages unsubscribe links, suppression and delivery. Preparation snapshots all current `waitlist_signups` addresses into D1, preserves existing Resend opt-outs, and creates a dedicated segment for this campaign only. Later signups are included in the next campaign.

All campaigns and test emails use `DigiShot <jan.michalek@trydigishot.com>` as the fixed sender.

## Setup

1. Create a Resend account, verify `trydigishot.com` as a sending domain, and enable marketing/Broadcasts with enough contact and sending capacity. Create a full-access API key (contacts, segments and broadcasts are needed).
2. Configure Worker secrets: `RESEND_API_KEY` and `EMAIL_ADMIN_TOKEN`. Generate the admin token with at least 32 random bytes. Keep both out of Git. Use separate secrets/accounts for any non-production environment; preview must never share production marketing contacts.
3. Apply `migrations/0003_email_campaigns.sql` to the target D1 database before using the studio. Fresh databases created with `schema.sql` already include these tables.
4. Deploy the branch to production when ready. No provider credentials or remote changes are included in this implementation.

## Use

Enter the admin token, subject, HTML and plain text alternative. Preview HTML and send a test to an address you control. Tests send real email through Resend; the unsubscribe link is a placeholder in tests.

Choose **Prepare campaign**. Keep the tab open while batches sync. If interrupted, reconnect and choose **Resume preparation** on that campaign. Content and recipients are frozen on creation; edits require a new campaign. Preparation never sends a broadcast. Send the ready campaign after checking its subject and counts; the send button asks for final confirmation. Bulk sending is allowed only when `ENVIRONMENT=production`. Preview/local can prepare and send tests if separately configured.

Resend rechecks subscription/suppression status at delivery, so the submitted count may differ from actual delivery. View final delivery, bounce and complaint results in Resend. New contacts are imported as subscribed; this tool assumes the waitlist addresses are eligible for the announcements you send. Existing unsubscribed contacts are never resubscribed.

The admin token stays in tab memory. The API requires it on every request and requires same-origin POSTs. The static composer shell is public and contains no secrets or database data. HTML previews run in an iframe without script/same-origin permissions, with network access restricted to HTTPS images. Do not share the token or paste it into the HTML.

Send transitions atomically from `ready` to `sending`, preventing concurrent/double submissions. A timeout or provider/database error becomes `uncertain`; a Worker termination can leave `sending`. Neither status can be sent again through the studio. Inspect the recorded Resend broadcast before resolving manually; never create a replacement blindly. `submitted` means accepted by the provider, not delivered to every inbox.

Preparation errors can be resumed. A lost response can leave an unused segment or draft in Resend, but cannot cause a broadcast to be sent. Archive/delete unused provider drafts and segments manually when no longer needed. Campaign history and snapshots stay in D1; the studio shows the latest 20 campaigns. Large audiences take time because synchronization respects Resend's default API request rate; concurrent users or other apps sharing the same account may still hit its rate limit.

API references: [Broadcasts](https://resend.com/docs/api-reference/broadcasts/create-broadcast), [Contacts](https://resend.com/docs/api-reference/contacts/create-contact), [Unsubscribes](https://resend.com/docs/dashboard/broadcasts/unsubscribe).
