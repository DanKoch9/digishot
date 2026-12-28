-- Allow invoice-only emails without replacing the original payment notification.
DROP TRIGGER trg_shop_customer_order_created;
DROP TRIGGER trg_shop_customer_status_changed;
DROP TRIGGER trg_shop_order_invoice;
DROP TRIGGER trg_shop_order_credit_note;
ALTER TABLE shop_customer_notifications RENAME TO old_shop_customer_notifications;

CREATE TABLE IF NOT EXISTS shop_customer_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    step TEXT NOT NULL CHECK (step IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped', 'invoice', 'credit_note', 'proof')),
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
INSERT INTO shop_customer_notifications (id, order_id, step, status, attempts, next_attempt_at,
    claim_token, claimed_at, provider_message_id, error_code)
SELECT id, order_id, step, status, attempts, next_attempt_at, claim_token, claimed_at, provider_message_id, error_code
FROM old_shop_customer_notifications;
DROP TABLE old_shop_customer_notifications;

CREATE INDEX IF NOT EXISTS idx_shop_customer_notifications_due ON shop_customer_notifications(status, next_attempt_at);

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_order_created AFTER INSERT ON shop_orders
WHEN NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped')
BEGIN
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, NEW.status);
END;

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_status_changed AFTER UPDATE OF status ON shop_orders
WHEN NEW.status != OLD.status
BEGIN
    UPDATE shop_customer_notifications SET status = 'skipped', error_code = 'STATUS_SUPERSEDED'
        WHERE order_id = NEW.id AND step != NEW.status AND step NOT IN ('paid', 'invoice', 'credit_note', 'proof') AND status = 'pending';
    INSERT INTO shop_customer_notifications (order_id, step)
        SELECT NEW.id, NEW.status WHERE NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped')
        ON CONFLICT(order_id, step) DO NOTHING;
END;

ALTER TABLE shop_orders ADD COLUMN sale_date TEXT;
ALTER TABLE shop_orders ADD COLUMN delivery_date TEXT;
ALTER TABLE shop_orders ADD COLUMN proof_issued_at TEXT;

ALTER TABLE shop_invoice_files RENAME TO old_shop_invoice_files;
CREATE TABLE IF NOT EXISTS shop_invoice_files (
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    kind TEXT NOT NULL CHECK (kind IN ('invoice', 'credit_note', 'proof')),
    pdf BLOB NOT NULL,
    PRIMARY KEY (order_id, kind)
);
INSERT INTO shop_invoice_files (order_id, kind, pdf) SELECT order_id, kind, pdf FROM old_shop_invoice_files;
DROP TABLE old_shop_invoice_files;

CREATE TRIGGER trg_shop_purchase_proof AFTER UPDATE OF proof_issued_at ON shop_orders
WHEN OLD.proof_issued_at IS NULL AND NEW.proof_issued_at IS NOT NULL
BEGIN
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, 'proof');
END;

CREATE TRIGGER trg_shop_purchase_dates_immutable BEFORE UPDATE OF sale_date, delivery_date, proof_issued_at ON shop_orders
WHEN (OLD.sale_date IS NOT NULL AND NEW.sale_date IS NOT OLD.sale_date) OR OLD.delivery_date IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'ISSUED_PURCHASE_DATES_IMMUTABLE');
END;

CREATE TRIGGER trg_shop_order_invoice AFTER UPDATE OF status, invoice_issued_at ON shop_orders
WHEN NEW.invoice_number IS NULL AND (
    (NEW.status = 'paid' AND OLD.status != 'paid') OR
    (NEW.status IN ('paid', 'shipped') AND NEW.status = OLD.status AND NEW.invoice_issued_at IS NOT NULL))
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

CREATE TRIGGER trg_shop_order_credit_note AFTER UPDATE OF stripe_refund_status, credit_note_issued_at ON shop_orders
WHEN NEW.invoice_number IS NOT NULL AND NEW.credit_note_number IS NULL AND
    ((NEW.payment_method = 'stripe' AND NEW.stripe_refund_status = 'succeeded') OR
     (NEW.payment_method = 'bank_transfer' AND NEW.credit_note_issued_at IS NOT NULL))
BEGIN
    INSERT INTO shop_invoice_sequences (environment, kind, year, last_number)
    SELECT NEW.environment, 'credit_note', CAST(substr(today, 1, 4) AS INTEGER), 1 FROM shop_business_date WHERE true
    ON CONFLICT(environment, kind, year) DO UPDATE SET last_number = last_number + 1;
    UPDATE shop_orders
    SET (credit_note_number, credit_note_issued_at) = (
        SELECT printf('D%04d%05d', year, last_number), today
        FROM shop_invoice_sequences, shop_business_date
        WHERE environment = NEW.environment AND kind = 'credit_note' AND year = substr(today, 1, 4))
    WHERE id = NEW.id;
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, 'credit_note');
END;
