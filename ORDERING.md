# DigiShot orders

The shop is custom HTML/JavaScript backed by the existing Worker and D1. There is
one camera per order, five colours, card payment via Stripe and cash on delivery where available.
There is no cart, shop platform, external QR service or bank reconciliation API.

## Routes

- `/` and `/landing`: Order buttons open `/order`, preserving the selected colour.
- `/order`: contact, delivery and payment selection.
- `/email`: shared dashboard with Newsletter (Campaigns / Compose new) and Orders
  on `dev.admin.trydigishot.com` (preview) or `admin.trydigishot.com` (production).
  One password login and secure server session connects both sections. `/admin/shop` redirects to `/email#orders`;
  payment settings are available inside Orders.
- `/api/shop/config`: public price, shipping fee, availability and widget key.
- `POST /api/shop/discount` checks a code against the current price before checkout.
- `/api/orders`: creates an order; `/api/orders/:request_id` retrieves payment
  details with its separate bearer secret. Customer addresses are never public.
- `/api/admin/shop/*`: authenticated settings, orders, status and email operations.

## Enable checkout

Apply migrations through `0024_discount_codes.sql` to the target D1 before deploying the code. The separate dev
target is `wrangler.dev-migrations.toml`; production remains a separate operation.
New installations start disabled, at 1,490 CZK plus a configurable shipping fee
(initially zero), with no receiving bank account.

Stock starts at zero for every color. Open **Stock** and use **Restocked** to add
the available units for each color. New orders deduct one unit at checkout.
Use **Restocked** to return a canceled order's unit to stock.

In Shop admin, enter a valid Czech IBAN and recipient, review camera/shipping
prices, and enable **Accept orders**. Payment message supports `{order}` and
`{vs}`. You can also set a due period (1–30 days), optional constant/specific
symbols, and an optional 1–3 digit variable-symbol prefix without a leading zero.
The unique seven-digit order ID is appended to the prefix. The server freezes
prices and payment settings on each order, and refuses a submission if settings
changed since the customer reviewed the total.

In **Codes**, enter a custom code or generate eight random characters. Choose a
whole CZK amount or percentage. One case-insensitive code applies per order and
stays reusable until disabled. Shipping is excluded. Percentage savings round to
the nearest crown when cash on delivery is available, otherwise to the nearest
haléř. Orders store the code and savings alongside the net camera price.

Production also enforces `SHOP_OPENS_AT` before accepting new orders. The launch
is **20 November 2026 at 18:00 Europe/Prague** (`17:00 UTC`). `Accept orders` must
still be enabled; turning it off always closes checkout. Public configuration
includes the opening time and server time, so pages opened before launch show
the Prague opening time and refresh automatically when buying becomes available.
Preview and local have no opening gate unless explicitly configured. Existing
receipts and retries remain accessible while new orders are closed.

Bank transfers and QR payments are disabled by default. Leave `BANK_TRANSFER_ENABLED`
unset. Existing receipts still show order totals and status without payment instructions.

In **Shipping**, export eligible pickup orders and upload the CSV to Packeta.
**Exported** is the final fulfillment stage. Export records the timestamp without
changing payment status or emailing the customer. Tracking sync is optional.
For a COD invoice, enter the actual sale and delivery dates after delivery.

The browser stores an unguessable receipt secret and the UUID used to deduplicate
submissions in sessionStorage for the current tab. Customer contact and shipping
details are never stored there. Older persistent receipt credentials are removed
when checkout opens. Only the secret's SHA-256 hash is stored in D1.
Refreshing or repeating a timed-out submission in the same tab returns the saved order. The
**Order another camera** action explicitly starts another order.

Checkout loads no Google Analytics, and its Content Security Policy limits scripts
and connections to this site and Cloudflare Turnstile. Order data is sent in a
same-origin JSON POST body, never in query parameters; receipt access uses an
Authorization header. Checkout documents and API responses use `no-store` and
`no-referrer`. Contact fields are cleared after successful submission and on
navigation. QR codes are generated locally without an external QR service.

Public receipt queries and responses include only payment/order status fields.
Admin order operations and notification queues are scoped to the deployment's
environment, providing an additional check if a database binding is misconfigured.
Keep production and preview D1 bindings, admin secrets and Cloudflare Access policies
separate. Admin access intentionally exposes customer details needed for fulfilment.
The dashboard uses an eight-hour HttpOnly cookie session after Cloudflare Access and password login. Browser storage never holds passwords or session tokens; legacy keys are deleted. Sign out revokes the server session and clears displayed customer data across open tabs. Production and development have separate PBKDF2-HMAC-SHA-256 password hashes; see `EMAIL_CAMPAIGNS.md` for generation, limits and rollout.

Worker telemetry retains fixed diagnostic codes, with automatic invocation logs
and tracing disabled and URL query-string redaction enabled. This configuration
does not change Cloudflare's separate edge/security logs, email-provider logs or
existing records. Cloudflare D1 and the intended fulfilment/customer mailboxes
still process personal data; restrict account and mailbox access accordingly.
Cloudflare documents [invocation log controls](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs)
and [URL query-string redaction](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/settings/methods/get/).

## Notifications

An SQL trigger creates the order's notification job in the same transaction as
the order and payment reference. Every order notifies
`jan.michalek@trydigishot.com` and `support@trydigishot.com` (CC) with shipping/contact details, colour, total and
variable symbol. These notifications do not subscribe customers to marketing.
They use Cloudflare's structured email API with HTML and text alternatives.
Customers receive an order confirmation and a payment confirmation when
payment is recorded. Packeta handles shipment updates. Customer messages have no CC and use UTF-8 text/HTML MIME alternatives.
Single-recipient order emails use the raw MIME adapter.

Each customer step has one durable job, committed atomically with the order or
status change. Duplicate requests do not duplicate emails. If an older update is
still pending when the order advances, it is skipped so a paid customer never
receives a stale payment request. Migration 0006 queues only the current status
for existing active orders; it does not replay historical steps or owner emails.

`ORDER_SENDING_ENABLED=true` enables transactional order emails.
Both production and preview have a binding restricted to the verified sender
`jan.michalek@trydigishot.com`, allowing customer recipients. Preview subjects
start with `[TEST]` and customer messages explicitly say not to pay. Local sending is disabled. **Do not pay test
orders**; a persistent banner identifies them on the customer payment page.

Checkout and status-change requests start processing immediately. Production's existing minute cron retries
pending jobs. Cloudflare Previews have no scheduled invocations: use **Process
pending emails** in dev admin to drain due retries during quiet periods. Known
provider throttling is retried up to five times. Failed and uncertain jobs are
visible per order; review provider logs before explicitly retrying uncertain
delivery because the provider might already have accepted the email. Admin lists
owner and customer step jobs separately; the processing button reports actual
attempts, provider acceptances and outstanding states. “Accepted by email provider”
does not guarantee inbox delivery. Concurrent
processors use atomic leases. Abandoned leases become uncertain after ten minutes.

## Development and checks

`npm run build`, `npm run typecheck`, and `npm test` cover the frontend, API,
SQLite transactions, QR payloads, email behavior and real Workers runtime. Public
checkout uses the `camera_order` Turnstile action. The local configuration uses Cloudflare's published
always-pass widget and never relaxes remote validation.

For a fresh local database, use the same `--persist-to /tmp/digishot-shop-local-state`
with both `wrangler d1 migrations apply DB --local --env local` and
`wrangler dev --env local`. This avoids mixing old bootstrap-only local state
with migration-managed state. Keep local fixtures separate from dev and production.

QR encoding is self-hosted in `public/lib/qrcodegen.js`, from
[Project Nayuki](https://www.nayuki.io/page/qr-code-generator-library), with its
MIT license retained. `public/order/qr.js` adds rendering and PNG downloads;
SPAYD generation follows the [QR Platba specification](https://qr-platba.cz/pro-vyvojare/specifikace-formatu/).
Public waitlist signup is closed. Newsletter campaigns remain available to existing subscribers.
