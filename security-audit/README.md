# DigiShot security audit — 19 October 2026

Source revision: `71a9de6`. Assessment: source review, bounded local adversarial tests, current upstream advisories, scoped Git history review, read-only Cloudflare configuration inspection, and a small number of read-only production HTTP/TLS requests. Application code and deployed settings were not changed.

No confirmed Turnstile validation bypass, SQL injection, DOM XSS, or public database-record disclosure was found in the reviewed paths. This is a bounded assessment, not a guarantee that the application cannot be compromised.

**Live follow-up:** The owner subsequently authorized solver testing on `https://dev.trydigishot.com`. [The live test report](live-dev-2026-10-19/README.md) records successful automated signup through the real page, rejected synthetic-page solver tokens, working replay rejection, 44 dev-host requests, and cleanup of the single synthetic signup. References below to untested live solving describe the initial assessment.

**Implemented hardening:** [Daily API budgets and Cloudflare bot protection](hardening/README.md) are now deployed to production and dev. The remaining findings below describe the initial audit unless the hardening report explicitly marks them addressed.

## Findings and priority

| ID | Severity / confidence | Finding | First action |
| --- | --- | --- | --- |
| S01 | Medium / reproduced | A duplicate signup can plant missing contact details on another person's registration | Stop unauthenticated enrichment; require mailbox ownership for changes |
| S02 | Medium / vulnerable pin confirmed, impact conditional | Image build dependency includes known decoder vulnerabilities | Upgrade Pillow and restrict image decoders |
| S03 | Medium if valid / credential validity unknown | A nonstandard Turnstile secret-like value exists in Git history | Identify the widget and rotate if applicable |
| S04 | Low / production confirmed | TLS 1.0 is accepted and HSTS is absent | Set minimum TLS 1.2; introduce HSTS after checking HTTPS coverage |
| S05 | Low / reproduced locally | Exact public totals reveal whether a candidate email was already stored | Publish bucketed or delayed totals |
| S06 | Low / reproduced | Signup email remains in navigation URLs | Transfer through session storage and scrub legacy query parameters |

Severity reflects this application's exposure. For example, the upstream Pillow heap-write advisory is High, but this app's affected path is a developer image build, not an established public upload endpoint. S03 is an investigation item, not a claim of an active production-secret leak.

## S01 — Unauthorized contact enrichment

Location: `src/server/routes/waitlist.ts:454–457`.

The POST handler inserts an email if absent, then unconditionally updates the matching row using `name = COALESCE(name, ?1), phone = COALESCE(phone, ?2)`. No mailbox ownership proof accompanies the update. A valid Turnstile challenge establishes neither ownership nor authorization to change that record.

Reproduction with the real handler and SQLite:

1. Create `victim@example.com` with no name or phone.
2. Submit the same address with an unrelated name and phone and a fixture representing a successful challenge.
3. The existing row acquires the submitted contact details.
4. Submit the real owner's contact details. The planted values remain because they are already non-null.

Prerequisites: knowledge or a guess of the email, unused contact fields, and a valid challenge within the IP budget. Existing non-null fields cannot be overwritten. An attacker can also pre-register a guessed address; this application does not verify mailbox ownership at registration.

Impact: contact integrity and misattribution of another person's phone/name to a registration. This does not disclose stored contact details to the attacker.

Remediation: make unauthenticated duplicate submissions a no-op. If enrichment is required, authorize it using a short-lived, single-use token delivered to the submitted mailbox and bound to the record and operation. Keep public acknowledgements uniform. CWE-862.

Evidence: `tests/security-audit.test.mjs`, first test.

## S02 — Vulnerable developer image-processing dependency

Locations: `scripts/requirements-images.txt:1`; `scripts/optimize_images.py:121`, `:213`, `:218`.

The requirements file pins `Pillow==12.3.0`. The maintainer lists that version as affected by an [OpenJPEG heap-buffer-write vulnerability](https://github.com/python-pillow/Pillow/security/advisories/GHSA-78g4-xqwv-q3g8), patched in 13.0.0. The [XBM CPU-exhaustion advisory](https://github.com/python-pillow/Pillow/security/advisories/GHSA-xgh8-jp6q-p5x8) also concerns default image format detection.

The build script calls `Image.open()` without a `formats=` allowlist. Filename extensions do not restrict which decoder examines supplied bytes. A malicious image substituted for an expected PNG/JPG could therefore reach unintended decoders when a developer runs `npm run build:images`.

Prerequisites: attacker influence over build input images and execution of the image-build command with an affected installation. No internet-facing image upload route was found. Installed Pillow and its linked codecs were not inspected, and no malicious image was executed.

Remediation: update the pin to the released Pillow 13.0.0 or a later reviewed patched release; use `formats=['PNG']` for expected PNG sources and `formats=['JPEG']` for expected JPEG sources. Keep pixel/resource limits and process untrusted build inputs with limited privileges. Verify generated image output after upgrading.

## S03 — Potential historical Turnstile secret exposure

Location: commit `5319d0ff`, `wrangler.toml:90` in that historical revision, under local environment variables.

A historical `TURNSTILE_SECRET` assignment contains a secret-like value that its comment calls a public dummy. It differs from the [documented public test secrets](https://developers.cloudflare.com/turnstile/troubleshooting/testing/#test-secret-keys) and the historical/current public sitekeys checked during the review. The value was redacted throughout the audit and was never submitted to Cloudflare or a third-party service.

Unknowns: whether it is a valid secret, which widget it belongs to, whether it has already been rotated, and whether repository access was public. The GitHub connector could not access the remote repository metadata. Production currently uses a `secret_text` binding; its value was not retrieved.

Remediation: identify the historical value privately and rotate its widget secret if it was real and remains active. Removing a value from the current file does not revoke historical credentials. After rotation, decide whether history cleanup is necessary. Add `.env*` and `.dev.vars*` ignore patterns with explicit exceptions for sanitized examples; the current `.gitignore` lacks these patterns. Do not rotate unrelated credentials based on this unverified candidate.

## S04 — Legacy TLS and missing HSTS

Production Cloudflare configuration on 19 October:

- `min_tls_version = "1.0"`.
- HSTS `enabled = false`, `max_age = 0`.
- Always Use HTTPS is enabled.

A bounded request to `https://trydigishot.com/` confirmed `TLSv1 / ECDHE-RSA-AES128-SHA`. A normal HTTPS HEAD response contained CSP, `nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`, but no `Strict-Transport-Security` header.

Impact: legacy clients can use obsolete TLS, and browsers receive no site-issued persistent HTTPS requirement. This is transport hardening; it does not show that modern clients can be forced to downgrade or that encrypted traffic was decrypted. HTTP redirection alone does not provide HSTS's browser enforcement.

Remediation: raise minimum TLS to 1.2, retaining TLS 1.3. Introduce HSTS with a short initial `max-age`, then increase after verifying all applicable hosts work over HTTPS. Add `includeSubDomains` or preload only after separately validating their scope. References: [minimum TLS configuration](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/minimum-tls/), [HSTS configuration](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/http-strict-transport-security/).

Read-only reproduction:

```bash
curl --connect-timeout 8 --max-time 15 --head https://trydigishot.com/
curl --connect-timeout 8 --max-time 15 --verbose --tlsv1.0 --tls-max 1.0 \
  --ciphers 'DEFAULT:@SECLEVEL=0' --output /dev/null https://trydigishot.com/
```

The second command intentionally permits a legacy cipher for assessment; it is not a recommended client configuration.

## S05 — Signup membership signal through exact totals

Locations: `src/server/routes/waitlist.ts:350–354`, `:478`.

POST returns the same acknowledgement for new and existing addresses, but GET returns exact totals. Each successful POST refreshes the local count cache. In a quiet local test: total `1`; submit an existing address; total stays `1`; submit an absent address; total becomes `2`.

Prerequisites: valid challenges, enough GET/POST budget, and sufficiently quiet traffic/cache visibility. Multiple PoPs and concurrent signups make results less reliable. Testing an absent address creates a signup and can trigger a confirmation; this is not a passive lookup or a way to list the database.

Remediation: publish rounded/bucketed totals or independently delayed snapshots instead of exact counts immediately refreshed by each POST. Uniform POST JSON alone cannot conceal a change visible through another endpoint. CWE-203.

Evidence: `tests/security-audit.test.mjs`, second test.

## S06 — Email address retained in navigation URLs

Locations: `public/waitlist.js:83`; `public/landing/landing.js:92–99`; `public/order/order.js:151–167`.

Home/landing navigation appends an email query parameter. Executing the real landing controller with `audit-check@example.com` produced `/order?from=landing&email=audit-check%40example.com`. The landing page also stores the email in session storage. The order page reads the query value without subsequently removing it.

Impact: the email enters browser history, copyable/shared links, and the hosting request URL. Actual persistent log retention of these asset requests was not established. No Google Analytics or cross-origin referrer leakage is claimed: fixed analytics metadata and the deployed `no-referrer` policy mitigate those paths.

Remediation: store the pending address in session storage in both entry flows and navigate without it. Read and immediately remove legacy `email` query parameters using `history.replaceState`; avoid replacing unrelated parameters. Define a usable fallback when storage is unavailable.

## Turnstile bypass research and residual abuse

The verifier checks Siteverify server-side before D1 changes, requires a boolean success, exact `waitlist_signup` action and approved hostname, rejects oversized/malformed tokens, and fails closed on missing secrets, provider failures and malformed responses. Remote limiter failures also fail closed. Local dummy acceptance is constrained to the explicit local environment, exact dummy token/secret, and loopback request host.

The production API configuration confirms a managed widget restricted to the production domain, production origin/hostname variables, a secret binding, both native limiter bindings, and the SQLite Durable Object binding. Widget configuration was read without retrieving a widget secret.

Reviewed primary repositories:

- [Theyka/Turnstile-Solver](https://github.com/Theyka/Turnstile-Solver), especially [api_solver.py](https://github.com/Theyka/Turnstile-Solver/blob/main/api_solver.py): browser automation obtains genuine tokens and supports caller-supplied action/cdata.
- [Body-Alhoha/turnaround](https://github.com/Body-Alhoha/turnaround), especially [utils/solver.py](https://github.com/Body-Alhoha/turnaround/blob/main/utils/solver.py): the inspected widget omits the required action and would be rejected unmodified.

These projects do not establish a cryptographic or server-validation bypass against this app. Their effectiveness against the deployed widget was not tested; untrusted repository code was not executed and no solver service was contacted. Browser automation or human solvers can potentially obtain legitimate tokens. Exact hostname/action checks do not prove that the requester is human. [Cloudflare's server-validation documentation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) describes expiry and single use; mocked provider tests validate this app's response handling, not Cloudflare's live token lifecycle.

R01 — Distributed signup/email abuse remains possible with valid tokens. Limits are per IP and full email string; there is no application-wide signup/email budget or mailbox ownership confirmation. A bounded local test accepted five distinct plus aliases from one IP fixture, rejected its sixth before Siteverify, then accepted the sixth from a second IP fixture. The real outbox/processor submitted six messages to a fake email binding. Alias routing to one mailbox depends on the recipient provider. This proves the application's missing global/per-recipient policy, not a live CAPTCHA bypass or actual email delivery. Existing identical-address duplicates do not trigger resends.

Recommended controls: global signup and outbound-email budgets, recipient/domain anomaly monitoring, queue/backlog alerts, and verified mailbox ownership before trusted profile changes. Do not blindly remove plus tags for every email provider. Static `cdata` alone does not solve distributed automation.

R02 — Alternate hostname exposure is confirmed. Cloudflare reports `workers.dev` and preview URLs enabled; a GET to `https://digishot.dany-koch-9.workers.dev/api/waitlist/config` returned the public production sitekey. The Worker is reachable there, outside the custom domain's zone. Worker-level validation and shared limits remain applicable; bypass of these was not demonstrated. Disable unused alternate/preview hosts, protect them with Access, or deliberately reject unwanted request hostnames. Assess equivalent coverage before relying on custom-domain WAF/rate-limit rules. [Cloudflare workers.dev documentation](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/).

## Coverage, evidence, and limits

Reviewed: Worker routing and environment separation; origin/CORS checks; JSON/body limits and validation; parameterized SQL and triggers; shared/native rate limits; Turnstile trust boundaries; confirmation outbox claims, retries, sender/recipient and MIME safety; frontend DOM/navigation/storage; static response policies; declared dependency advisories; allowed source history; selected deployed Cloudflare metadata and live headers/TLS.

The scoped credential review covered 53 commits and 128 unique blobs across 33 allowed tracked paths. No nonfixture credential-pattern match was established in current allowed source. This is not an exhaustive secret scan.

The existing `npm test` suite passed outside the sandbox: 78 unit tests, 10 Worker/assets runtime tests, and 14 Python schema tests. Initial sandbox runs stalled at MIME-parser subprocess tests or failed Worker startup; those incomplete runs were stopped and are not counted as passes.

Additional reproducible artifacts:

```bash
node --test tests/security-audit.test.mjs
node --test tests/security-turnstile-audit.test.mjs
node --test tests/security-worker-audit.test.mjs
```

All three artifacts passed together: 23 test nodes, zero failures. The first contains three evidence cases, including the demonstrated vulnerabilities and bounded residual email abuse. Passing evidence assertions mean the observed behavior is reproducible, not that it is desirable. Replace/invert those assertions when fixing the findings. The second contains 11 tests covering 145 verification/origin scenarios with no real provider traffic. The third exercises 64 bounded HTTP cases using the actual Worker, D1, Durable Object and native rate-limit bindings. One mismatched Content-Length request was rejected by the HTTP client before Worker dispatch; 63 cases reached the runtime. The concurrent burst allowed five of twelve requests and rejected seven before additional provider calls or inserts. Runtime commands require localhost listener permission.

Limitations: no destructive production traffic, live signup/email generation, stress/volumetric test, paid solver execution, live valid-token replay, real inbox routing test, D1 customer-data read, or secret retrieval. Remote GitHub settings were unavailable through the installed connector (404), so branch protection, repository visibility, Actions permissions and deployment-token scopes were not established. Lockfiles, installed dependencies, generated runtime declarations, binary images and the other user-excluded paths were not inspected; a complete installed/transitive dependency audit remains outstanding. Deployed source equivalence to the reviewed revision was not proven. Source plus read-only deployment review does not replace a separately scoped production abuse test.

Additional maintenance observations: local Wrangler uses a nonstandard public sitekey with a documented dummy secret; verify interactive local signup with the documented test pair. The analytics module explicitly grants storage automatically; review this separately against the intended privacy/consent behavior. Neither observation was treated as a confirmed remote security exploit.
