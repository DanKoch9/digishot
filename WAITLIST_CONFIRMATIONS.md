# Waitlist confirmations: operation and deployment

New validated registrations atomically create one signup, one confirmation job,
and the counter update. Duplicates enrich missing name/phone and return the original
VIP pass without creating a job or starting a send. Existing signups get no backfill.
The email uses the supplied Czech wording, subject `Díky za zápis na DigiShot waitlist! 📸`,
`DigiShot <welcome@trydigishot.com>`, and `Reply-To: support@trydigishot.com`.
Both HTML and plain text are built from fixed server-side paragraphs.

## Delivery contract

The outbox is authoritative. `confirm_sent = 1` means the native binding returned
a nonempty provider message ID and D1 committed the acceptance. **It does not mean
inbox delivery.** There is no exactly-once guarantee across Cloudflare and D1.

An atomic conditional `UPDATE ... RETURNING` claims a due pending job, increments
attempts, and assigns a random claim token before calling the provider. Completion
writes require that token. New signups start their job through `ctx.waitUntil()`;
the one-minute scheduler recovers stale claims and considers at most ten due jobs.

| Outcome | State / action |
| --- | --- |
| Nonempty `messageId` | `sent`; trigger derives `confirm_sent = 1` in the same write |
| `E_RATE_LIMIT_EXCEEDED` | `pending`, due in 60 seconds |
| `E_DAILY_LIMIT_EXCEEDED` | `pending`, due in 24 hours |
| Confirmed payload, sender, recipient, suppression or header rejection | `failed` |
| Retryable rejection on attempt five | `failed` |
| Unknown error, internal error, delivery error, malformed success | `uncertain` |
| No provider response within 15 seconds | `uncertain`; the original promise may still finalize a late acceptance |
| `sending` claim older than ten minutes | `uncertain`, retaining its claim token |
| Provider accepted, D1 finalization failed | Retry D1 writes up to three times without sending again; otherwise stale recovery makes it `uncertain` |

Only the two documented quota/rate codes are automatically retried. Error messages
never select retries. `sent`, `uncertain`, and `failed` jobs cannot be automatically
claimed. A late known acceptance may finalize `uncertain` only with the original
token. Acceptance finalization is idempotent if D1 committed but its acknowledgement
was lost. See the [native Workers API](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/)
for structured errors and acceptance results.

## Configuration

Production defaults approve only `https://trydigishot.com` and
`https://www.trydigishot.com`, with the corresponding Turnstile hostnames.
JSON POSTs require an approved `Origin`, a valid email, and
`cf-turnstile-response`. Siteverify must return success, `waitlist_signup` action,
and an approved hostname before database writes. Oversized bodies are rejected.
Expired/replayed tokens require fresh verification; the modal resets after every
submission attempt. Production and Preview missing/failing rate-limit bindings
fail closed. Production missing/failing Turnstile bindings fail closed. There is
no public send or resend route.

Rate limits use one SQLite-backed Durable Object per IP and operation: GET stats
and widget configuration share 30 requests per 60 seconds; POST allows five.
Counters survive Worker isolate changes and runtime restarts. A storage
transaction prevents concurrent requests from exceeding the budget, and alarms
clear expired windows. Remote keys use only Cloudflare's `CF-Connecting-IP`.
Native rate-limit bindings remain an additional guard. API responses use
`Cache-Control: no-store`; internal count caching still saves D1 reads.
`runtime.js` exports the Worker and limiter; `exports.WaitlistRateLimiter` declares
the SQLite namespace without D1 migrations. Preview namespaces are isolated.

| Setting | Production |
| --- | --- |
| `DB` | Existing `digishot` D1 database |
| `EMAIL` | Native `send_email`, only `allowed_sender_addresses = ["welcome@trydigishot.com"]` |
| `TURNSTILE_SITEKEY` | Managed widget's public sitekey; exposed by `/api/waitlist/config` |
| `TURNSTILE_SECRET` | Worker secret; never in config, frontend, commands or logs |
| `WAITLIST_POST_LIMITER` / `WAITLIST_GET_LIMITER` | Existing native production bindings |
| `WAITLIST_RATE_LIMITER` | Shared Durable Object budget, required in production and Preview |
| `ALLOWED_ORIGINS` | Comma-separated exact HTTPS origins; no wildcard |
| `TURNSTILE_HOSTNAMES` | Comma-separated exact hostname allowlist |
| `CONFIRMATION_SENDING_ENABLED` | Shipped `false`; set `true` after delivery gates pass |
| `triggers.crons` | `["* * * * *"]` |

Omit `destination_address` and `allowed_destination_addresses`. In the Email Service
Dashboard, keep **Drop suppressed recipients off**. This is an account/domain
setting, not a Wrangler binding option; suppression should yield an explicit
`E_RECIPIENT_SUPPRESSED` rejection.

Local configuration uses `ENVIRONMENT = "local"`, isolated local D1, the published
dummy Turnstile pair, no email binding, and no cron. Its narrow dummy-token exception
accepts Cloudflare's documented localhost/`test` response and its observed
`example.com`/missing-action response with `metadata.result_with_testing_key = true`,
only for the exact published dummy pair on an approved loopback request. Production
rejects dummy keys. Preview sending is disabled even if its flag is accidentally
enabled. Previews approve `https://dev.trydigishot.com` and hostname
`dev.trydigishot.com`; configure a separate managed widget + secret for that domain.
See [Turnstile testing](https://developers.cloudflare.com/turnstile/troubleshooting/testing/).

## Remote dev branch: dev.trydigishot.com

The `dev` branch uses the `digishot-dev` database declared under
`previews.d1_databases`. Confirm the deployed dev Preview's `DB` binding matches
database ID `4f2f8a9b-d8ef-4dc6-9a54-1ca182e0dc2a` before applying migrations.
`wrangler.dev-migrations.toml` explicitly selects this remote database for D1
commands, independently of the top-level production binding:

```bash
npx wrangler d1 migrations list DB --remote --config wrangler.dev-migrations.toml
npx wrangler d1 migrations apply DB --remote --config wrangler.dev-migrations.toml
```

Create a separate **managed** Turnstile widget for `dev.trydigishot.com`, with
pre-clearance disabled. Put its public sitekey in `TURNSTILE_SITEKEY` under
`[previews.vars]` in `wrangler.toml`. The frontend already supplies action
`waitlist_signup`. Store the secret on the existing `dev` Worker Preview:

```bash
npx wrangler preview secret put TURNSTILE_SECRET --name dev
```

Paste the secret at the interactive prompt. This updates and redeploys that
Preview. Push the config/code changes to the existing `dev` branch build workflow
to deploy the updated frontend and Worker together. Keep
`CONFIRMATION_SENDING_ENABLED = "false"`; previews also enforce no sending in code.
Test a new registration and a duplicate at `https://dev.trydigishot.com`; expect
one pending job, zero attempts, and `confirm_sent = 0`.

```bash
npx wrangler d1 execute DB --remote --config wrangler.dev-migrations.toml --command "SELECT status, attempts, COUNT(*) AS jobs FROM waitlist_confirmation_outbox GROUP BY status, attempts"
```

These preview-secret commands assume Cloudflare Workers Previews, matching the
repository's `[previews]` configuration. If the dev branch instead deploys a
separate Worker, set `TURNSTILE_SECRET` on that dev Worker in its Dashboard settings;
verify its actual `DB` binding and deployment configuration before proceeding.

## Local verification

Use the existing dependencies. Tests need Node 25+ (TypeScript stripping,
`node:sqlite`, and Node test mocks), Python 3, and SQLite via Python. No new project
dependencies are needed. Running tools must not inspect generated runtime types,
compiled CSS, `node_modules`, `package-lock.json`, or `.wrangler` contents.

```bash
npm test
WRANGLER_LOG_PATH=/tmp/digishot-wrangler.log npx wrangler d1 migrations apply DB --local --env local --persist-to /tmp/digishot-d1
WRANGLER_LOG_PATH=/tmp/digishot-wrangler.log npx wrangler dev --env local --persist-to /tmp/digishot-d1 --test-scheduled
```

Open `http://localhost:8787`; submit through the modal's dummy widget. Inspect
local D1 with Wrangler commands using the same `--persist-to`. Confirm one signup
and pending job, `confirm_sent = 0`, duplicate response with the same pass, and no
email calls. Invoke the local scheduler with `curl http://localhost:8787/__scheduled`;
local jobs remain unsent. A database created from the current `schema.sql` already
includes the new column: do not then blindly apply numbered migrations to that same database.
Use migrations for existing deployments and a fresh local migration database.

```bash
WRANGLER_LOG_PATH=/tmp/digishot-wrangler.log npx wrangler d1 execute DB --local --env local --persist-to /tmp/digishot-d1 --command "SELECT status, attempts, COUNT(*) AS jobs FROM waitlist_confirmation_outbox GROUP BY status, attempts"
WRANGLER_LOG_PATH=/tmp/digishot-wrangler.log npx wrangler deploy --dry-run --env="" --outdir /tmp/digishot-worker-build
```

The automated suite executes production SQL on real SQLite and exercises concurrent
signups/processors, uniqueness/FKs, retries, token guards, stale recovery, lost D1
acknowledgements, crash/DB failure after acceptance, legacy rows, trigger rollback,
indexed email/due/stale queries, token/origin/rate failures, widget refresh, and exact
template content. Local D1 checks complement these tests; neither proves live delivery.

## Dashboard gates before enabling sending

1. Confirm **Workers Paid**, Email Sending onboarding for `trydigishot.com`, and
   verification of its required sending DNS records. Arbitrary recipients require
   Workers Paid according to [pricing](https://developers.cloudflare.com/email-service/platform/pricing/).
2. Verify `welcome@trydigishot.com` is permitted by the binding. Although the
   [recipient limits](https://developers.cloudflare.com/email-service/platform/limits/)
   allow arbitrary recipients after domain onboarding, the
   [binding page](https://developers.cloudflare.com/email-service/configuration/send-bindings/)
   still mentions verified destinations. Require a successful native-binding send
   to a **real address you own that is not a preverified destination**. Record any
   account restriction; leave sending disabled if it fails. Do not change providers.
3. Create a **managed** Turnstile widget for apex/www with action `waitlist_signup`
   supplied by the frontend. Put its public key in `TURNSTILE_SITEKEY`, and store
   its secret with `npx wrangler secret put TURNSTILE_SECRET --env=""` (interactive
   prompt). Use a separate real widget/secret for an approved preview domain.
4. Verify the existing inbound mailbox or Email Routing rule for
   `support@trydigishot.com`. Sending-domain verification does not configure inbound
   support mail. Send an actual reply from the owned recipient and confirm receipt.
5. Confirm suppression dropping is off and observe successful provider acceptance
   and delivery logs. Record the message ID, headers, HTML/plain-text rendering,
   receipt at the non-preverified address, and receipt of its reply. These checks
   are pending until actually performed; automated mocks are not evidence for them.

Run the native-binding gate in an isolated smoke D1 database containing only the
owned test signup. Register it through an approved preview's real Turnstile flow
(preview never sends). A temporary **private, scheduled-only Worker** can import
`processSignupConfirmation`, bind that same smoke DB and `EMAIL`, and invoke the
processor for that one known signup ID with `ENVIRONMENT = "production"` and
`CONFIRMATION_SENDING_ENABLED = "true"`. Export no fetch handler, add no public
route, and use private Cloudflare test tooling to invoke its scheduled handler.
Remove the temporary smoke Worker after recording the result. Do not enable the
production backlog just to perform the recipient gate.

## Coordinated production deployment

1. Check the active database's migration ledger and schema through D1 SQL tooling.
   Take the normal D1 backup/recovery checkpoint. If the initial table was bootstrapped
   without migration tracking, `0001` is safe (`CREATE IF NOT EXISTS`); inspect the
   ledger rather than manually rerunning `ALTER TABLE`. `0002` adds the column once,
   seeds/repairs existing counters monotonically, and installs triggers without
   inserting jobs for old rows. Do not apply `schema.sql` to upgrade an old DB.
2. Apply production migrations **before** code deployment:
   `npx wrangler d1 migrations apply DB --remote --env=""`.
   Do not edit `0001` or run request-time column alterations.
3. Configure bindings/secrets/sitekey and verify all gates above. Keep sending
   `false` for the first coordinated Worker/frontend deployment. Run the dry run
   and deploy the Worker with its assets together: `npx wrangler deploy --env=""`.
   The previous frontend cannot satisfy the new token requirement, so avoid a
   split rollout. Build CSS with the existing build command if new classes require
   it, without inspecting the compiled CSS output.
4. Verify `/api/waitlist/config` returns only the public key, apex/www registration
   succeeds with real verification, and replay/wrong-origin/rate failures create
   no rows. New registrations should produce pending jobs while sending is off.
5. Review pending jobs accumulated since migration installation. Set
   `CONFIRMATION_SENDING_ENABLED = "true"` and redeploy after gates pass. Verify the
   one-minute cron and native EMAIL binding are present. A newly registered owned
   address should become `sent`, with one provider call; duplicate submission must
   leave job count, attempts, and VIP number unchanged. Recheck actual receipt/reply.
6. Monitor the outbox and Email Sending logs after activation. Retain the recorded
   gate results with the deployment record; do not store recipient PII in public docs.

## Monitoring and private reconciliation

Worker logs contain job IDs, hashed claim correlation, states, and fixed sanitized
codes, never recipient addresses, message content, raw claim tokens, or secrets.
Use D1's restricted admin tooling for investigating a specific signup. Monitor:

```sql
SELECT status, attempts, COUNT(*) AS jobs
FROM waitlist_confirmation_outbox GROUP BY status, attempts;

SELECT id, attempts, error_code, claimed_at, next_attempt_at, provider_message_id
FROM waitlist_confirmation_outbox
WHERE status IN ('uncertain', 'failed', 'sending') ORDER BY id;

SELECT COUNT(*) AS disagreements
FROM waitlist_signups AS s
WHERE s.confirm_sent != CASE WHEN EXISTS (
    SELECT 1 FROM waitlist_confirmation_outbox AS j
    WHERE j.signup_id = s.id AND j.status = 'sent'
) THEN 1 ELSE 0 END;
```

Use Email **Sending** logs for outbound results. Cloudflare notes that the Email
Routing summary can label Worker sends as dropped even when delivered; see
[limits](https://developers.cloudflare.com/email-service/platform/limits/).
Investigate `uncertain`, `failed`, persistent sending claims, growing pending
backlogs, and sanitized database/security failures. An acceptance is not proof of
inbox delivery, so review delivery/bounce events too.

For private reconciliation, first disable sending, allow active processors to
finish, and establish that the original processor has ended. Ten minutes alone is
not proof that it ended. Inspect provider logs using the job's claimed timestamp,
privately associated signup, and any known message ID. Establish either confirmed
acceptance or confirmed nonacceptance; absence of a provider log is insufficient.
Keep inconclusive jobs `uncertain`.

With confirmed acceptance, repair the same job using the retained token and actual
provider ID (parameterize values in admin tooling):

```sql
UPDATE waitlist_confirmation_outbox
SET status = 'sent', provider_message_id = ?, error_code = NULL
WHERE id = ? AND claim_token = ? AND status IN ('sending', 'uncertain');
```

With confirmed nonacceptance and the processor ended, an operator may explicitly
requeue **the same job** if fewer than five attempts have been used:

```sql
UPDATE waitlist_confirmation_outbox
SET status = 'pending', next_attempt_at = ?, claim_token = NULL,
    claimed_at = NULL, provider_message_id = NULL, error_code = 'MANUAL_NONACCEPTANCE'
WHERE id = ? AND claim_token = ? AND status IN ('uncertain', 'failed') AND attempts < 5;
```

Check the affected row count before re-enabling sending. Preserve attempts; never
reset them or replace a job to bypass the five-attempt limit. At five attempts,
retain `failed`/`uncertain` evidence. Do not set `confirm_sent` directly: triggers
derive it and reject disagreement. Do not delete jobs to hide an uncertain send.

## Rollback

Set `CONFIRMATION_SENDING_ENABLED = "false"`, remove the production cron
(`crons = []`), and redeploy. Let active sends finish and investigate their evidence.
Keep the migrated table, outbox, claim tokens, provider IDs, attempts, and flag
triggers. Keep the secure signup/frontend pair deployed; sending can remain off
while new jobs accumulate. Revert application code only as a coordinated Worker
and frontend release that preserves the security and schema contract. Do not drop
the outbox, reverse the migration, backfill legacy rows, or automatically requeue
uncertain jobs.
