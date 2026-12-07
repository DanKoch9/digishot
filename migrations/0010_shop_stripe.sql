ALTER TABLE shop_orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'bank_transfer'
    CHECK (payment_method IN ('bank_transfer', 'stripe'));
ALTER TABLE shop_orders ADD COLUMN stripe_session_id TEXT;
CREATE UNIQUE INDEX idx_shop_orders_stripe_session ON shop_orders(stripe_session_id)
    WHERE stripe_session_id IS NOT NULL;
