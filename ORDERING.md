# DigiShot orders

The shop is custom HTML/JavaScript backed by the existing Worker and D1. There is
one camera per order, five colours, Czech address delivery and CZK bank transfer.
There is no cart, shop platform, external QR service or bank reconciliation API.

## Routes

- `/` and `/landing`: Order buttons open `/order`, preserving the selected colour.
- `/order`: contact/address form followed by QR Platba and payment details.
- `/admin/shop`: settings and orders on `dev.admin.trydigishot.com` (preview) or
  `admin.trydigishot.com` (production). Uses the existing email admin key.
- `/api/shop/config`: public price, shipping fee, availability and widget key.
- `/api/orders`: creates an order; `/api/orders/:request_id` retrieves payment
  details with its separate bearer secret. Customer addresses are never public.
- `/api/admin/shop/*`: authenticated settings, orders, status and email operations.

## Enable checkout

Apply `0005_shop.sql` to the target D1 before deploying the code. The separate dev
target is `wrangler.dev-migrations.toml`; production remains a separate operation.
New installations start disabled, at 1,490 CZK plus a configurable shipping fee
(initially zero), with no receiving bank account.

In Shop admin, enter a valid Czech IBAN and recipient, review camera/shipping
prices, and enable **Accept orders**. Payment message supports `{order}` and
`{vs}`. You can also set a due period (1–30 days), optional constant/specific
symbols, and an optional 1–3 digit variable-symbol prefix without a leading zero.
The unique seven-digit order ID is appended to the prefix. The server freezes
prices and payment settings on each order, and refuses a submission if settings
changed since the customer reviewed the total.

Check your bank before marking an order paid. Statuses are awaiting payment,
paid, shipped and cancelled. Paid orders can be shipped or cancelled; shipped
and cancelled orders are terminal. Scanning or downloading a QR never marks paid.
After the payment deadline the customer is asked to contact DigiShot before paying.

The browser stores an unguessable receipt secret in localStorage, separately from
the UUID used to deduplicate submissions. Only its SHA-256 hash is stored in D1.
Refreshing or repeating a timed-out submission returns the saved order. The
**Order another camera** action explicitly starts another order.

## Notifications

An SQL trigger creates the order's notification job in the same transaction as
the order and payment reference. Every order notifies
`jan.michalek@trydigishot.com` and `daniel.koch@trydigishot.com` (CC) with shipping/contact details, colour, total and
variable symbol. These notifications do not subscribe customers to marketing.
They use Cloudflare's structured email API with HTML and text alternatives.
Legacy waitlist emails retain their existing raw MIME adapter.

`ORDER_SENDING_ENABLED=true` enables sending independently of waitlist emails.
Both production and preview have a binding; preview recipients are restricted to
Jan and Daniel and subjects start with `[TEST]`. Local sending is disabled. **Do not pay test
orders**; a persistent banner identifies them on the customer payment page.

Requests start processing immediately. Production's existing minute cron retries
pending jobs. Cloudflare Previews have no scheduled invocations: use **Process
pending emails** in dev admin to drain due retries during quiet periods. Known
provider throttling is retried up to five times. Failed and uncertain jobs are
visible per order; review provider logs before explicitly retrying uncertain
delivery because the provider might already have accepted the email. Concurrent
processors use atomic leases. Abandoned leases become uncertain after ten minutes.

## Development and checks

`npm run build`, `npm run typecheck`, and `npm test` cover the frontend, API,
SQLite transactions, QR payloads, email behavior and real Workers runtime. Public
checkout uses the `camera_order` Turnstile action; historical waitlist validation
retains its original action. The local configuration uses Cloudflare's published
always-pass widget and never relaxes remote validation.

For a fresh local database, use the same `--persist-to /tmp/digishot-shop-local-state`
with both `wrangler d1 migrations apply DB --local --env local` and
`wrangler dev --env local`. This avoids mixing old bootstrap-only local state
with migration-managed state. Keep local fixtures separate from dev and production.

QR encoding is self-hosted in `public/lib/qrcodegen.js`, from
[Project Nayuki](https://www.nayuki.io/page/qr-code-generator-library), with its
MIT license retained. `public/order/qr.js` adds rendering and PNG downloads;
SPAYD generation follows the [QR Platba specification](https://qr-platba.cz/pro-vyvojare/specifikace-formatu/).
Historical waitlist records and email tools remain intact; the storefront does
not import or display the previous signup/modal flow.
