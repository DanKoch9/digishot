ALTER TABLE shop_orders ADD COLUMN language TEXT NOT NULL DEFAULT 'cz' CHECK (language IN ('cz', 'en'));

CREATE TABLE IF NOT EXISTS shop_customer_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    step TEXT NOT NULL CHECK (step IN ('awaiting_payment', 'paid', 'shipped')),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'uncertain', 'failed', 'skipped')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    claim_token TEXT,
    claimed_at INTEGER,
    provider_message_id TEXT,
    error_code TEXT,
    UNIQUE (order_id, step)
);
CREATE INDEX IF NOT EXISTS idx_shop_customer_notifications_due ON shop_customer_notifications(status, next_attempt_at);

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_order_created AFTER INSERT ON shop_orders
WHEN NEW.status IN ('awaiting_payment', 'paid', 'shipped')
BEGIN
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, NEW.status);
END;

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_status_changed AFTER UPDATE OF status ON shop_orders
WHEN NEW.status != OLD.status
BEGIN
    UPDATE shop_customer_notifications SET status = 'skipped', error_code = 'STATUS_SUPERSEDED'
        WHERE order_id = NEW.id AND step != NEW.status AND status = 'pending';
    INSERT INTO shop_customer_notifications (order_id, step)
        SELECT NEW.id, NEW.status WHERE NEW.status IN ('awaiting_payment', 'paid', 'shipped')
        ON CONFLICT(order_id, step) DO NOTHING;
END;

-- Existing orders receive only their current update, never historical payment requests.
INSERT INTO shop_customer_notifications (order_id, step)
    SELECT id, status FROM shop_orders WHERE status IN ('awaiting_payment', 'paid', 'shipped')
    ON CONFLICT(order_id, step) DO NOTHING;
