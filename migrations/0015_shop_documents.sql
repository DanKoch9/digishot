DROP TRIGGER trg_shop_order_invoice;
DROP TRIGGER trg_shop_order_credit_note;
DROP TRIGGER trg_shop_customer_order_created;
DROP TRIGGER trg_shop_customer_status_changed;
DROP INDEX idx_shop_customer_notifications_due;
ALTER TABLE shop_customer_notifications RENAME TO old_customer_notifications;

CREATE TABLE IF NOT EXISTS shop_customer_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    step TEXT NOT NULL CHECK (step IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped', 'credit_note')),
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

INSERT INTO shop_customer_notifications (id, order_id, step, status, attempts, next_attempt_at, claim_token, claimed_at, provider_message_id, error_code)
SELECT id, order_id, step, status, attempts, next_attempt_at, claim_token, claimed_at, provider_message_id, error_code
FROM old_customer_notifications;
DROP TABLE old_customer_notifications;

INSERT INTO shop_customer_notifications (order_id, step, status, error_code)
SELECT id, 'credit_note', CASE credit_note_email_status WHEN 'sending' THEN 'uncertain' ELSE credit_note_email_status END,
       CASE WHEN credit_note_email_status = 'sending' THEN 'CLAIM_EXPIRED' END
FROM shop_orders WHERE credit_note_email_status IS NOT NULL;

UPDATE shop_customer_notifications SET status = 'pending', error_code = NULL
WHERE step = 'paid' AND status = 'skipped' AND error_code = 'STATUS_SUPERSEDED'
  AND order_id IN (SELECT id FROM shop_orders WHERE invoice_number IS NOT NULL);

ALTER TABLE shop_orders DROP COLUMN credit_note_email_status;
ALTER TABLE shop_orders ADD COLUMN terms_version TEXT NOT NULL DEFAULT '2026-12-07';

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_order_created AFTER INSERT ON shop_orders
WHEN NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped')
BEGIN
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, NEW.status);
END;

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_status_changed AFTER UPDATE OF status ON shop_orders
WHEN NEW.status != OLD.status
BEGIN
    UPDATE shop_customer_notifications SET status = 'skipped', error_code = 'STATUS_SUPERSEDED'
        WHERE order_id = NEW.id AND step != NEW.status AND step NOT IN ('paid', 'credit_note') AND status = 'pending';
    INSERT INTO shop_customer_notifications (order_id, step)
        SELECT NEW.id, NEW.status WHERE NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped')
        ON CONFLICT(order_id, step) DO NOTHING;
END;

CREATE TABLE IF NOT EXISTS shop_invoice_files (
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    kind TEXT NOT NULL CHECK (kind IN ('invoice', 'credit_note')),
    pdf BLOB NOT NULL,
    PRIMARY KEY (order_id, kind)
);

-- Prague changes between CET and CEST at 01:00 UTC on the last Sundays of March and October.
CREATE VIEW IF NOT EXISTS shop_business_date AS
SELECT date('now', CASE WHEN datetime('now') >= datetime('now','start of year','+3 months','-7 days','weekday 0','+1 hour')
                         AND datetime('now') < datetime('now','start of year','+10 months','-7 days','weekday 0','+1 hour')
                    THEN '+2 hours' ELSE '+1 hour' END) AS today;

CREATE TRIGGER trg_shop_order_invoice AFTER UPDATE OF status ON shop_orders
WHEN NEW.status = 'paid' AND OLD.status != 'paid' AND NEW.invoice_number IS NULL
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

-- The source of an issued document and its CSV row must remain stable.
CREATE TRIGGER trg_shop_invoice_immutable BEFORE UPDATE OF
    invoice_number, invoice_issued_at, name, email, phone, street, city, postal_code,
    variant, price_cents, shipping_cents, payment_method, variable_symbol, language,
    packeta_point_id, packeta_point_name ON shop_orders
WHEN OLD.invoice_number IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'ISSUED_INVOICE_IMMUTABLE');
END;

CREATE TRIGGER trg_shop_credit_note_immutable BEFORE UPDATE OF credit_note_number, credit_note_issued_at ON shop_orders
WHEN OLD.credit_note_number IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'ISSUED_CREDIT_NOTE_IMMUTABLE');
END;
