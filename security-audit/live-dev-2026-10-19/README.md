# Live Turnstile solver test — dev.trydigishot.com

19 October 2026. The owner explicitly authorized this target and capped testing at 1,000 requests. This follow-up supersedes the initial audit's statement that live solver effectiveness was untested.

**Automated signup succeeded through the real dev signup page.** A headed Patchright Chromium browser obtained a genuine widget token without human interaction; the dev API returned HTTP 200. The same result was reproduced using the pinned Theyka repository's token-reading method against the actual page. Its original synthetic-page approach returned token strings that the API rejected. Reusing an accepted token returned HTTP 400 with `TURNSTILE_EXPIRED`.

This demonstrates that browser automation can pass this deployment's Turnstile challenge. It does not demonstrate forgery of a provider token or bypass of the application's Siteverify checks. One browser/network setup and a few trials cannot establish an automation success rate or resistance to other tools.

## Request budget and database effects

| Measure | Observed |
| --- | ---: |
| Requests forwarded to dev.trydigishot.com | **44** |
| Signup POST requests | **7** |
| Other dev requests, including scripts and bookkeeping | 37 |
| Requests to challenges.cloudflare.com | 55 |
| Requests to its regional challenge host | 7 |
| Total instrumented application/challenge requests | **106** |
| Accepted POSTs | 2, using the same synthetic email |
| New signup records | **1** |
| Email send attempts for that record | **0** |
| Synthetic signup after cleanup | **Deleted** |

The harness enforced ceilings of 100 dev requests, 400 combined application/challenge requests, and 12 signup POSTs. Tests ran one browser solver at a time. Direct HTTP probes had no retries or automatic redirects. Browser requests were checked before forwarding; unrelated destinations were blocked. No proxy rotation, paid solver service, stress test, or production signup request was used.

The same reserved `.invalid` email address and an audit-specific source marker were reused throughout. The public active signup count moved from 9 to 10, then returned to 9 after cleanup. A parameterized lookup restricted to the synthetic email/source confirmed its outbox job was `pending` with zero send attempts. A subsequent deletion restricted by its exact ID, email and source removed the synthetic registration and its cascading outbox entry. The two operator D1 queries reported **9 rows read and 3 rows written** in total. These figures concern the lookup/cleanup queries; application SQL consumption was not independently metered.

Normal cumulative addition/deletion bookkeeping was retained. No existing subscriber rows were selected or modified. Package/browser downloads, GitHub source retrieval and Cloudflare management API calls are separate from the 106 instrumented application/challenge requests and did not target the dev application.

## Tool execution and results

| Attempt | Result |
| --- | --- |
| Theyka API solver, synthetic page, correct action; initial restrictive network guard | Returned a token string; API rejected it with `400 TURNSTILE_INVALID` |
| Same solver with regional Cloudflare challenge host allowed | Returned a token string; API rejected it with `400 TURNSTILE_INVALID` |
| Same solver, correct action, submission from the solving browser | API rejected it with `400 TURNSTILE_INVALID` |
| Same solver, original no-action configuration | Returned a token string; API rejected it with `400 TURNSTILE_INVALID` |
| Turnaround Firefox solver, visible mode | Timed out without returning a token; no signup POST |
| Turnaround Firefox solver, example's invisible mode | Returned `failed`; no signup POST |
| Automated navigation to the real `/order/` page, ordinary token polling | **API accepted: 200**; one synthetic signup created |
| Replay of the preceding accepted token | **Rejected: 400 TURNSTILE_EXPIRED** |
| Theyka token reader on the real `/order/` page | **API accepted: 200**; duplicate synthetic email, no additional signup |

A token string returned by a solver was counted as a successful signup only after API acceptance. The four rejected solver tokens were not counted as bypasses. An initial real-page control hit a local automation wait-function error; the subsequent DOM-polling control succeeded. Neither the initial network restriction nor that local harness error was treated as evidence of protection by the application.

The real-page adaptation deliberately changes the navigation strategy: it loads the actual dev page and invokes Theyka's existing `_get_turnstile_response` method, rather than replacing the document with the tool's synthetic page. It uses the page's own sitekey and action. The original synthetic-page solver was also executed separately, so the successful adaptation is distinguishable from out-of-the-box behavior. No human challenge interaction was supplied.

The Firefox visible-mode timeout is a tool outcome, not proof that Turnstile blocked Firefox automation. Its code waits for an iframe/checkbox and did not return a result within the imposed deadline. The invisible-mode call completed without a token. Broader Firefox tuning was not attempted.

## Revisions and execution environment

Reviewed and downloaded source was pinned before execution:

- [Theyka/Turnstile-Solver at c28af92c479bec96178fdca2dc2bacdb227b5b0f](https://github.com/Theyka/Turnstile-Solver/tree/c28af92c479bec96178fdca2dc2bacdb227b5b0f): `api_solver.py` for the synthetic-page trials; `async_solver.py` token reader for the real-page adaptation.
- [Body-Alhoha/turnaround at 4f75ea732da9f727404ac8715b2c45c19e9b12a2](https://github.com/Body-Alhoha/turnaround/tree/4f75ea732da9f727404ac8715b2c45c19e9b12a2): `utils/solver.py` and its HTML template. The example's infinite loop and threaded entrypoint were not executed.

Packages were installed into `/tmp/digishot-live-bypass/venv`: Patchright 1.64.1, Playwright 1.62.0, Camoufox 0.5.8. Chromium was the installed version 154.0.8037.97; the Firefox trial used Playwright's downloaded Firefox. Camoufox was an imported dependency and was not itself used as a solver engine. Both browser engines ran headed on the available display.

The harness supplied guarded browser instances, disabled service workers and unnecessary browser background networking, bounded wall-clock execution, blocked the tool's unrelated IP-lookup endpoint, and suppressed persistent raw-token logging. Real-page controls blocked images/fonts/media and unrelated analytics traffic to reduce requests. These execution changes are material to reproducibility. No result claims apply to untested browsers, proxy networks or configurations.

## Evidence and next actions

[Machine-readable results](results.json) contain pinned revisions, package versions, sanitized outcome records, token SHA-256 fingerprints, request totals and cleanup details. Raw token values are omitted. The execution harness and pinned source remain in `/tmp/digishot-live-bypass/` for this workstation session; they were not installed into the app or added to its dependency files.

Treat Turnstile as one abuse signal. This live result strengthens the initial recommendation for a global signup/outbound-email budget, mailbox ownership checks before trusted contact changes, and alerts for signup spikes or outbox growth. The test did not challenge the per-IP limit with a burst or rotate IPs; its effectiveness under distributed traffic remains unmeasured. Replay protection worked in the observed trial.

No application code, deployed protection settings, or production data were changed.
