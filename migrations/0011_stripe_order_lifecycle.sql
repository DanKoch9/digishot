ALTER TABLE shop_orders ADD COLUMN stripe_expires_at INTEGER;
ALTER TABLE shop_orders ADD COLUMN stripe_payment_intent_id TEXT;
ALTER TABLE shop_orders ADD COLUMN stripe_refunded_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_orders ADD COLUMN stripe_disputed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_orders ADD COLUMN stripe_refund_requested_at INTEGER;
ALTER TABLE shop_orders ADD COLUMN stripe_refund_status TEXT
    CHECK (stripe_refund_status IN ('pending', 'succeeded', 'failed'));
ALTER TABLE shop_orders ADD COLUMN stripe_reconcile_after INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_shop_orders_stripe_refund_pending ON shop_orders(environment, stripe_reconcile_after, id)
    WHERE stripe_refund_status = 'pending';

CREATE UNIQUE INDEX idx_shop_orders_stripe_payment_intent ON shop_orders(stripe_payment_intent_id)
    WHERE stripe_payment_intent_id IS NOT NULL;

CREATE INDEX idx_shop_orders_stripe_expiry ON shop_orders(environment, stripe_expires_at, id)
    WHERE payment_method = 'stripe' AND status = 'awaiting_payment';

-- Existing unpaid Stripe orders get a grace period from migration time.
UPDATE shop_orders SET stripe_expires_at = unixepoch() + 1800
    WHERE payment_method = 'stripe' AND status = 'awaiting_payment';

CREATE TRIGGER trg_shop_release_stripe_stock AFTER UPDATE OF status ON shop_orders
WHEN OLD.payment_method = 'stripe' AND OLD.status = 'awaiting_payment' AND NEW.status = 'cancelled'
BEGIN
    UPDATE shop_stock SET quantity = quantity + 1 WHERE variant = OLD.variant;
END;
