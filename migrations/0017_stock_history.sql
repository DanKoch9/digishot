CREATE TABLE IF NOT EXISTS shop_stock_history (
    id INTEGER PRIMARY KEY,
    variant TEXT NOT NULL REFERENCES shop_stock(variant),
    reason TEXT NOT NULL CHECK (reason IN ('opening', 'order', 'cancelled', 'restock', 'set')),
    quantity_before INTEGER,
    quantity_after INTEGER NOT NULL,
    order_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO shop_stock_history (variant, reason, quantity_after)
    SELECT variant, 'opening', quantity FROM shop_stock
    WHERE NOT EXISTS (SELECT 1 FROM shop_stock_history);

-- Apply each movement in the same statement. Only admin changes invalidate pending restocks.
CREATE TRIGGER trg_shop_apply_stock_change AFTER INSERT ON shop_stock_history
WHEN NEW.reason != 'opening'
BEGIN
    UPDATE shop_stock SET quantity = NEW.quantity_after,
        version = version + (NEW.reason IN ('restock', 'set'))
    WHERE variant = NEW.variant;
END;

DROP TRIGGER trg_shop_order_stock;
CREATE TRIGGER IF NOT EXISTS trg_shop_order_stock AFTER INSERT ON shop_orders
BEGIN
    SELECT RAISE(ABORT, 'SHOP_OUT_OF_STOCK')
    WHERE NEW.status != 'claimed_payment' AND NOT EXISTS (
        SELECT 1 FROM shop_stock WHERE variant = NEW.variant AND quantity > 0
    );
    INSERT INTO shop_stock_history (variant, reason, quantity_before, quantity_after, order_id)
        SELECT variant, 'order', quantity, quantity - 1, NEW.id FROM shop_stock WHERE variant = NEW.variant;
END;

DROP TRIGGER trg_shop_release_stripe_stock;
CREATE TRIGGER trg_shop_release_stripe_stock AFTER UPDATE OF status ON shop_orders
WHEN OLD.payment_method = 'stripe' AND OLD.status = 'awaiting_payment' AND NEW.status = 'cancelled'
BEGIN
    INSERT INTO shop_stock_history (variant, reason, quantity_before, quantity_after, order_id)
        SELECT variant, 'cancelled', quantity, quantity + 1, OLD.id FROM shop_stock WHERE variant = OLD.variant;
END;
