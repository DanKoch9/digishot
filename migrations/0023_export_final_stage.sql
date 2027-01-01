-- Export is independent of payment. Preserve the last recorded time for older
-- completed orders without an export timestamp. Do not replay mail or invoices.
DROP TRIGGER trg_shop_customer_order_created;
DROP TRIGGER trg_shop_customer_status_changed;
DROP TRIGGER trg_shop_order_invoice;
DROP TRIGGER trg_shop_order_stock;
DROP TRIGGER trg_shop_release_unshipped_stock;
DROP INDEX idx_shop_orders_stripe_expiry;

ALTER TABLE shop_orders RENAME COLUMN status TO previous_status;
ALTER TABLE shop_orders ADD COLUMN status TEXT NOT NULL DEFAULT 'awaiting_payment'
    CHECK (status IN ('awaiting_payment', 'claimed_payment', 'paid', 'cancelled'));
UPDATE shop_orders SET
    packeta_exported_at = CASE WHEN previous_status = 'shipped' THEN coalesce(packeta_exported_at, updated_at) ELSE packeta_exported_at END,
    status = CASE WHEN previous_status != 'shipped' THEN previous_status
                  WHEN payment_method = 'cod' THEN 'awaiting_payment' ELSE 'paid' END;
ALTER TABLE shop_orders DROP COLUMN previous_status;

-- Retain historical delivery attempts outside the live notification queue.
CREATE TABLE shop_retired_notifications AS
    SELECT id, order_id, step, status, attempts, next_attempt_at, claim_token, claimed_at, provider_message_id, error_code
    FROM shop_customer_notifications;
DROP TABLE shop_customer_notifications;

CREATE TABLE IF NOT EXISTS shop_customer_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    step TEXT NOT NULL CHECK (step IN ('awaiting_payment', 'claimed_payment', 'paid', 'invoice', 'credit_note', 'proof')),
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
INSERT INTO shop_customer_notifications
    SELECT id, order_id, step, status, attempts, next_attempt_at, claim_token, claimed_at, provider_message_id, error_code
    FROM shop_retired_notifications WHERE step != 'shipped';
DELETE FROM shop_retired_notifications WHERE step != 'shipped';

CREATE INDEX IF NOT EXISTS idx_shop_customer_notifications_due ON shop_customer_notifications(status, next_attempt_at);

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_order_created AFTER INSERT ON shop_orders
WHEN NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid')
BEGIN
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, NEW.status);
END;

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_status_changed AFTER UPDATE OF status ON shop_orders
WHEN NEW.status != OLD.status
BEGIN
    UPDATE shop_customer_notifications SET status = 'skipped', error_code = 'STATUS_SUPERSEDED'
        WHERE order_id = NEW.id AND step != NEW.status AND step NOT IN ('paid', 'invoice', 'credit_note', 'proof') AND status = 'pending';
    INSERT INTO shop_customer_notifications (order_id, step)
        SELECT NEW.id, NEW.status WHERE NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid')
        ON CONFLICT(order_id, step) DO NOTHING;
END;

CREATE TRIGGER IF NOT EXISTS trg_shop_order_stock AFTER INSERT ON shop_orders
BEGIN
    SELECT RAISE(ABORT, 'SHOP_OUT_OF_STOCK')
    WHERE NEW.status != 'claimed_payment' AND NOT EXISTS (
        SELECT 1 FROM shop_stock WHERE variant = NEW.variant AND quantity > 0
    );
    INSERT INTO shop_stock_history (variant, reason, quantity_before, quantity_after, order_id)
        SELECT variant, 'order', quantity, quantity - 1, NEW.id FROM shop_stock WHERE variant = NEW.variant;
END;

CREATE INDEX idx_shop_orders_stripe_expiry ON shop_orders(environment, stripe_expires_at, id)
    WHERE payment_method = 'stripe' AND status = 'awaiting_payment';

CREATE TRIGGER trg_shop_release_cancelled_stock AFTER UPDATE OF status ON shop_orders
WHEN OLD.payment_method IN ('stripe', 'cod') AND OLD.status = 'awaiting_payment' AND NEW.status = 'cancelled'
BEGIN
    INSERT INTO shop_stock_history (variant, reason, quantity_before, quantity_after, order_id)
        SELECT variant, 'cancelled', quantity, quantity + 1, OLD.id FROM shop_stock WHERE variant = OLD.variant;
END;

CREATE TRIGGER trg_shop_order_invoice AFTER UPDATE OF status, invoice_issued_at ON shop_orders
WHEN NEW.invoice_number IS NULL AND (
    (NEW.status = 'paid' AND OLD.status != 'paid') OR
    (NEW.status = OLD.status AND NEW.invoice_issued_at IS NOT NULL AND
        (NEW.status = 'paid' OR (NEW.payment_method = 'cod' AND NEW.status = 'awaiting_payment'
            AND NEW.packeta_exported_at IS NOT NULL AND NEW.delivery_date IS NOT NULL))))
BEGIN
    INSERT INTO shop_invoice_sequences (environment, kind, year, last_number)
    SELECT NEW.environment, 'invoice', CAST(substr(today, 1, 4) AS INTEGER), 1 FROM shop_business_date WHERE true
    ON CONFLICT(environment, kind, year) DO UPDATE SET last_number = last_number + 1;
    UPDATE shop_orders
    SET (invoice_number, invoice_issued_at) = (
        SELECT printf('%04d%05d', year, last_number), today
        FROM shop_invoice_sequences, shop_business_date
        WHERE environment = NEW.environment AND kind = 'invoice' AND year = substr(today, 1, 4))
    WHERE id = NEW.id;
    -- Normal payment emails already include the invoice.
    INSERT INTO shop_customer_notifications (order_id, step)
        SELECT NEW.id, 'invoice' WHERE NEW.status = OLD.status;
END;
