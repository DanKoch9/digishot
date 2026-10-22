# Deployed security hardening — 19 October 2026

Production version: `656bc4a4-1960-47dd-83ba-256367fa58b7`.
Dev preview deployment: `64b5d474-a116-414a-899b-666e9b4df383` (preview 49).
Both environments were deployed and smoke-tested. No D1 schema migration or
Durable Object replacement was required.

## Daily API budgets

- 1,000 admitted POST requests per UTC day to `/api/waitlist`.
- 10,000 admitted GET requests per UTC day, shared by `/api/waitlist` and
  `/api/waitlist/config`.
- Production and preview use their separate existing Durable Object namespaces.
- Within each environment, all IPs, PoPs, hostnames and Worker instances share
  stable `daily:v1:POST` and `daily:v1:GET` counter objects.
- Counters are atomic and persist across restarts. They reset at 00:00 UTC,
  including when an alarm is delayed. D1 is not used to store these counters.

Origin/host and per-IP minute checks run first. Each admitted request then
reserves its daily slot before body parsing, Siteverify or D1 access. Malformed
or duplicate admitted POSTs also consume a slot; rejected per-IP requests do not.
The caps count HTTP admissions, not D1 billing rows or SQL statements.

Exhaustion returns HTTP **503**, `Cache-Control: no-store`,
`Retry-After: <seconds until midnight UTC>`, and:

```json
{
  "success": false,
  "code": "DAILY_LIMIT_EXCEEDED",
  "error": "Daily request limit reached. Please try again after midnight UTC."
}
```

Unavailable/malformed remote counters fail closed with 503. Existing per-IP
minute limits still return 429. Health endpoints, OPTIONS/preflight, unsupported
methods and static assets are outside these daily budgets. Local development
without a Durable Object binding can continue without the global check.

## Cloudflare bot protection

The `trydigishot.com` zone is on Cloudflare Free. Its Bot Management API now
reports `fight_mode: true` and `enable_js: true`. Only `fight_mode` changed from
the previous configuration; unrelated crawler/AI settings were preserved.
See the [before](cloudflare-bots-before.json) and [after](cloudflare-bots-after.json)
snapshots.

[Bot Fight Mode](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/)
is domain-wide. Free does not provide the Enterprise bot-score/JavaScript-result
WAF controls, and no subscription was upgraded. Enabling this mode does not
establish that every browser automation tool is blocked. The daily gate applies
even when an automated browser gets a valid Turnstile token.

Remote waitlist API request URLs must match `ALLOWED_ORIGINS`. The parent and
preview `workers.dev` hosts cannot be used to bypass the custom zone's bot
protection; the live parent config URL was verified to return 403. Health
checks remain available without database access.

## CSP and document delivery

Cloudflare's injected JavaScript detector needs a nonce in the origin CSP.
Known HTML URLs now run the Worker first and fetch their unchanged content
through the `ASSETS` binding. The Worker adds a fresh cryptographically random
128-bit script nonce. Cloudflare uses it for its injected bootstrap, as described
in its [CSP integration documentation](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/#if-you-have-a-content-security-policy-csp).

HTML uses `Cache-Control: no-store`, has no ETag/Last-Modified validators, and
conditional asset headers are stripped to prevent pairing cached HTML with a
different nonce. Scripts, styles, fonts and images keep direct asset-first
routing and their existing cache behavior. No HTML content or generated CSS was
edited, and `script-src` still excludes `unsafe-inline` and `unsafe-eval`.

This adds a Worker invocation for HTML navigation; those document requests do
not query D1 or consume the waitlist API budgets. When adding an HTML page, add
its canonical/redirect paths to `DOCUMENT_PATHS` and `assets.run_worker_first`.

## Validation

- `npm run typecheck`: passed; Wrangler regenerated the `ASSETS` binding types.
- `npm test`: 83 unit tests, 12 runtime tests and 14 Python schema tests passed.
- Explicit audit artifacts: 23 additional tests passed.
- Runtime tests cover the exact last slot at both caps under concurrent calls
  from two Workers, persistence after restart, and UTC midnight reset.
- Handler tests reject exhausted/broken daily budgets before D1 or Siteverify,
  share GET stats/config budgets, preserve health availability, and reject
  alternate API hosts before counters or database access.
- Document tests check unchanged content, fresh nonces, preserved CSP, conditional
  requests, and existing asset routing/cache behavior.
- Production/dev browser checks loaded the signup form and public config,
  completed Turnstile, loaded Cloudflare's detector and received `cf_clearance`
  without the previous main-page inline-script CSP rejection. Cloudflare's own
  challenge frame still reports internal `data:` connection probes; the site's
  CSP was not broadened for them.
- Production health/config and two document HEAD requests returned 200; the
  parent alternate-host config returned 403. No signup POSTs were made by these
  smoke checks and no live daily budget was intentionally exhausted.

Sanitized live check results are recorded in [verification.json](verification.json).
Existing audit findings outside the requested daily-budget/bot-protection work
remain separate, including unauthenticated contact enrichment.

## Rollback

Previous production version: `56a4c2c2-5b81-4f38-b844-ca3a47bf2c02`.

```sh
npx wrangler rollback 56a4c2c2-5b81-4f38-b844-ca3a47bf2c02 --env= --message "Rollback daily-budget and nonce changes"
```

Rolling back the Worker does not roll back zone settings. To restore the previous
Bot Fight configuration, update only `fight_mode` to `false` through the Bot
Management API or dashboard; `enable_js` was already true. No response-header
transform rule remains from the temporary nonce compatibility check.
