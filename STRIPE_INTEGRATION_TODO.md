# Stripe test Checkout on dev

New camera orders on the configured `dev.trydigishot.com` preview and local checkout use an embedded Stripe test form. Placeholder configuration disables new orders on those storefronts until their keys and Price are set. Production orders and existing bank-transfer orders use the QR receipt. Keep the two Stripe keys, Price and webhook destination in the same Stripe sandbox. The credential-dependent checks below are pending.

## Set up the dev preview

Confirm that the Stripe sandbox has access to Checkout Form. Dahlia's SDK marks `initCheckoutFormSdk` as a beta feature requiring account access. [Stripe SDK declaration](https://github.com/stripe/stripe-js/blob/v9.17.0/types/stripe-js/stripe.d.ts#L1199-L1209)

1. In Stripe's sandbox, create a product named DigiShot camera with one **one-time CZK Price**. Set its unit amount to the camera price in the dev shop, excluding shipping. For example, `shop_settings.price_cents = 149000` means **1,490.00 CZK**. All color variants use one price. When changing the camera price, configure a matching Stripe Price and account for outstanding orders that still carry the previous price.
2. In `[previews.vars]`, replace `STRIPE_CAMERA_PRICE_ID = "price_..."` with the actual Price ID and replace `VITE_STRIPE_PUBLISHABLE_KEY = ""` with the sandbox's `pk_test_…` key. The Worker serves the key as `stripe_publishable_key` from `GET /api/shop/config` to the static order page. Leave production variables free of Stripe credentials. [Worker configuration](./wrangler.toml)
3. Before deploying the branch to the named dev preview, apply the schema to **digishot-dev**. The migration records the payment method and a unique nullable Checkout Session ID. Historical orders default to `bank_transfer`. [Migration](./migrations/0010_shop_stripe.sql) · [Dev D1 target](./wrangler.dev-migrations.toml)

   ```sh
   npx wrangler d1 migrations apply DB --remote --config wrangler.dev-migrations.toml
   ```

4. In the Stripe sandbox's Workbench, create a webhook event destination for **your account**, delivering snapshot events to `https://dev.trydigishot.com/api/stripe/webhook`. Subscribe to `checkout.session.completed` and `checkout.session.async_payment_succeeded`. Use the SDK's API version, `2026-11-18.endive` for the locked `stripe@23.2.0`. Copy the endpoint's `whsec_…` signing secret. [Webhook setup](https://docs.stripe.com/webhooks) · [Stripe Node version guide](https://github.com/stripe/stripe-node/wiki/)
5. Set both secrets on the **named dev preview** using the interactive prompts. Use the sandbox's `sk_test_…` key for the first command and the endpoint signing secret for the second. Use the existing dev deployment workflow or `npx wrangler preview --name dev` to deploy the updated branch. A named preview must already exist for its secrets commands. [Cloudflare preview configuration](https://developers.cloudflare.com/workers/previews/configuration/)

   ```sh
   npx wrangler preview secret put STRIPE_SECRET_KEY --name dev
   npx wrangler preview secret put STRIPE_WEBHOOK_SECRET --name dev
   ```

6. In the dev shop admin, enable ordering, check the camera and shipping prices, and restock the color you will test. Use a test inbox you control for preview orders. Preview can send real emails bearing the test label. [Shop and notification operations](./ORDERING.md)

## Run locally

Use the local D1 database and the same Stripe sandbox. Configure the local public key and Price under `[env.local.vars]`. Start the Stripe CLI listener and copy its own signing secret to the ignored `.dev.vars.local` file along with the sandbox secret key. Keep the listener running. [Stripe CLI testing](https://docs.stripe.com/checkout/fulfillment?ui=checkout-form)

```sh
stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded --forward-to http://localhost:8787/api/stripe/webhook
```

```dotenv
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

```sh
npx wrangler d1 migrations apply DB --local --env local
npm run dev
```

Open `http://localhost:8787/order` and enable the local shop with stock for the chosen variant. Local email delivery is disabled. Inspect its D1 queue to verify fulfillment. [Local configuration](./wrangler.toml) · [Notification worker](./src/server/lib/order-notifications.ts)

## Checkout contract

`POST /api/orders` validates the order and Turnstile, freezes the camera and shipping amounts in CZK minor units, and reserves one camera. The browser holds the order UUID and receipt bearer token in the current tab's session storage. It sends `POST /api/create-checkout-session` with `Content-Type: application/json`, `Authorization: Bearer <receipt token>`, and `{"order_id":"<order UUID>"}`. The response is `{"client_secret":"<Stripe Session client secret>"}`. The server compares the Session currency and total with the saved order before releasing the secret. Refreshing the page resumes an open Session. [Order endpoint](./src/server/routes/orders.ts) · [Receipt storage](./public/order/receipt-storage.js)

| Checkout Session field | Configured value |
| --- | --- |
| `ui_mode`, `mode` | `form`, `payment` |
| `billing_address_collection` | `auto` |
| `phone_number_collection.enabled`, `automatic_tax.enabled` | `false`, `false` |
| `submit_type`, `integration_identifier` | `auto`, `custom_embedded_web_0001` |
| `allowed_payment_method_types`, `adaptive_pricing.enabled` | `["card"]`, `false` |
| `payment_method_collection` | Omitted for this one-time payment |
| `line_items[0]` | `{price: STRIPE_CAMERA_PRICE_ID, quantity: 1}` |
| `line_items[1]` | When frozen shipping exceeds zero, quantity `1` with inline `price_data.currency = "czk"`, `unit_amount = shipping_cents`, and `product_data.name = "Shipping"` |
| `client_reference_id` | Saved order UUID, identical to the request's `order_id` |
| `return_url` | `${DOMAIN}/return?session_id={CHECKOUT_SESSION_ID}`, with the validated storefront origin as `DOMAIN` |

Stripe's request idempotency key is `checkout:<order UUID>:initial:<camera Price ID>` on first creation. If the stored Session expires, its ID replaces `initial` in the key for its successor. A completed Session waits for the webhook. [Session creation and webhook implementation](./src/server/routes/stripe.ts) · [Stripe Session fields](https://docs.stripe.com/api/checkout/sessions/create)

The dev checkout document loads `https://js.stripe.com/dahlia/stripe.js` in its head. The browser calls `initCheckoutFormSdk({clientSecret, appearance})`, creates the form with `layout: "expanded"`, and mounts it in `#checkout-form`. On `confirm`, the form uses the actions from `loadActions()` and passes `{formConfirmEvent: event}` to `confirm()`. Dark mode uses theme `night` and `colorPrimary: "#a2b997"`. Light mode uses theme `stripe` and `colorPrimary: "#42633b"`. Both use `borderRadius: "10px"`. [Order UI](./public/order/order.js) · [Dahlia SDK types](https://github.com/stripe/stripe-js/blob/v9.17.0/types/stripe-js/checkout.d.ts) · [Stripe CSP reference](https://docs.stripe.com/security/guide)

On `/return`, the original tab authenticates to the receipt API and refreshes the status while confirmation is pending. The URL's Session ID does not authorize receipt access or fulfillment. The signed webhook checks test mode, Session ID, currency, frozen total and paid status, then transitions the awaiting Stripe order to `paid`. The existing status trigger queues one customer `paid` notification per order. [Receipt UI](./public/order/receipt.js) · [Customer notification trigger](./migrations/0008_shop_claimed_payment.sql) · [Stripe fulfillment guide](https://docs.stripe.com/checkout/fulfillment?ui=checkout-form)

## Verify before signing off

Run the checkout, shop and receipt privacy tests locally using the repository's supported Node version. The fixtures simulate Stripe and D1 without dev credentials.

```sh
node --experimental-vm-modules --test --test-isolation=none tests/*checkout*.test.mjs tests/shop.test.mjs tests/order-privacy.test.mjs
```

The following checks need the configured dev keys, Price, event destination and test inventory. Use Stripe test cards with a future expiry and any three-digit CVC. [Stripe test cards](https://docs.stripe.com/testing)

| Pending checkout check | Expected result |
| --- | --- |
| Pay with `4242 4242 4242 4242`. Refresh between order creation and confirmation. | One order, one reservation and the same open Session. The return receipt becomes paid after the webhook. |
| Pay with `4000 0000 0000 0002`. | The form displays the decline. The order remains awaiting payment and has zero paid notifications. Retrying in the same tab reuses the order. |
| Pay with `4000 0000 0000 3220` and complete the 3-D Secure challenge. | The challenge opens and returns to a test receipt. Webhook confirmation changes the order to paid once. |
| Redeliver one successful event in Workbench. Open its return URL in a fresh tab. | Redelivery leaves one paid queue row and the stock count unchanged. A fresh tab has no credentials for the receipt. |

For each scenario, record the test order's UUID and chosen variant's stock **before** checkout. Use the following read-only queries in dev D1 or local D1. Substitute the fixture UUID and variant. Compare stock before submission, after reservation, after refresh and after webhook redelivery.

```sql
SELECT quantity FROM shop_stock WHERE variant = 'blush';
SELECT id, status, payment_method, stripe_session_id, price_cents, shipping_cents
FROM shop_orders WHERE request_id = '<order UUID>';
SELECT n.step, n.status, n.attempts
FROM shop_customer_notifications n JOIN shop_orders o ON o.id = n.order_id
WHERE o.request_id = '<order UUID>' AND n.step = 'paid';
```

After a successful charge, expect quantity to have decreased by exactly one, one `paid` order and one `paid` queue row. In preview, check the customer inbox for one test-labeled paid email. If a preview job remains pending, use **Process pending emails** in the dev admin. A local queue row verifies enqueueing with email delivery disabled. [Notification delivery](./src/server/lib/order-notifications.ts)
