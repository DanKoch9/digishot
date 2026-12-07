# Stripe checkout rollout

Production uses bank transfer while `STRIPE_CHECKOUT_ENABLED` is false.
Keep Stripe credentials and webhook delivery configured while any existing
Stripe orders require fulfillment, reconciliation, or refunds.

## Sandbox setup

1. Apply D1 migrations through `0011_stripe_order_lifecycle.sql` to the intended
   sandbox environment. The migration gives existing unpaid Stripe orders a
   30-minute grace period and keeps their associated Sessions.
2. Use the same sandbox for the publishable key, restricted API key, and webhook
   destination. The server needs Checkout Session read, create and expire
   access and Refund read and write access. Checkout line items use the D1 order
   snapshot in CZK. A pre-created Stripe Price ID is unnecessary.
3. Set `VITE_STRIPE_PUBLISHABLE_KEY` and `STRIPE_CHECKOUT_ENABLED` in the
   environment config. Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`
   as Worker secrets. For local testing, use the ignored `.dev.vars.local`
   file and the signing secret from the local Stripe CLI listener.
4. Configure `POST /api/stripe/webhook` with snapshot events using
   `2026-11-18.endive`. Subscribe to `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`,
   `refund.created`, `refund.updated`, `refund.failed`, and
   `charge.dispute.created`. Test delivery to the intended environment.
   [Stripe webhooks](https://docs.stripe.com/webhooks)

## Verify before enabling live checkout

- Use sandbox cards to check success, decline, and 3-D Secure in an actual
  browser. Verify duplicate or redelivered events produce one paid transition
  and one customer payment confirmation.
- Abandon an order before and after the Session is created. The Worker
  reconciles expired reservations on its scheduled run. It releases stock once
  after the Session expires or when the order never had a Session. Confirm the
  scheduler runs in the environment you are testing. Local Wrangler has no
  automatic cron.
- Complete a sandbox payment and issue a full remaining refund from shop admin.
  Confirm the payment shows as refunded and cannot be marked shipped. Refunds
  do not automatically add inventory. Restock after confirming the item is
  available for sale. Review disputes in Stripe.
- Use Workers Logs to alert on `stripe_paid_order_mismatch`,
  `stripe_paid_session_invalid`, and reconciliation failures. When a refund
  request times out, refresh the order and retry the same request in shop admin.
  A pending request is checked against Stripe on later scheduled runs.
- Verify the live account supports the embedded Checkout Form and configure
  the HTTPS webhook and live Worker secrets before turning on the checkout
  flag. Keep the saved CZK total and existing order emails.
  [Stripe go-live checklist](https://docs.stripe.com/get-started/checklist/go-live)

To pause new Stripe orders, set `STRIPE_CHECKOUT_ENABLED` to false. Bank
transfer handles new orders. Keep the Stripe configuration available for
existing orders.
