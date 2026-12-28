CREATE TABLE IF NOT EXISTS shop_invoice_sequences (
    environment TEXT NOT NULL CHECK (environment IN ('production', 'preview', 'local')),
    kind TEXT NOT NULL CHECK (kind IN ('invoice', 'credit_note')),
    year INTEGER NOT NULL CHECK (typeof(year) = 'integer' AND year BETWEEN 2025 AND 2100),
    last_number INTEGER NOT NULL DEFAULT 0 CHECK (typeof(last_number) = 'integer' AND last_number >= 0),
    PRIMARY KEY (environment, kind, year)
);

ALTER TABLE shop_orders ADD COLUMN invoice_number TEXT;
ALTER TABLE shop_orders ADD COLUMN invoice_issued_at TEXT;
ALTER TABLE shop_orders ADD COLUMN credit_note_number TEXT;
ALTER TABLE shop_orders ADD COLUMN credit_note_issued_at TEXT;
ALTER TABLE shop_orders ADD COLUMN credit_note_email_status TEXT
    CHECK (credit_note_email_status IN ('pending', 'sending', 'sent', 'uncertain', 'failed'));

CREATE UNIQUE INDEX idx_shop_orders_invoice_number ON shop_orders(environment, invoice_number)
    WHERE invoice_number IS NOT NULL;
CREATE UNIQUE INDEX idx_shop_orders_credit_note_number ON shop_orders(environment, credit_note_number)
    WHERE credit_note_number IS NOT NULL;

CREATE TRIGGER trg_shop_order_invoice AFTER UPDATE OF status ON shop_orders
WHEN NEW.status = 'paid' AND OLD.status != 'paid' AND NEW.invoice_number IS NULL
BEGIN
    INSERT INTO shop_invoice_sequences (environment, kind, year, last_number)
    VALUES (NEW.environment, 'invoice', CAST(strftime('%Y', 'now') AS INTEGER), 1)
    ON CONFLICT(environment, kind, year) DO UPDATE SET last_number = last_number + 1;
    UPDATE shop_orders
    SET invoice_number = printf('%04d%05d', CAST(strftime('%Y', 'now') AS INTEGER),
            (SELECT last_number FROM shop_invoice_sequences
             WHERE environment = NEW.environment AND kind = 'invoice'
               AND year = CAST(strftime('%Y', 'now') AS INTEGER))),
        invoice_issued_at = date('now')
    WHERE id = NEW.id AND invoice_number IS NULL;
END;

CREATE TRIGGER trg_shop_order_credit_note AFTER UPDATE OF stripe_refund_status ON shop_orders
WHEN NEW.stripe_refund_status = 'succeeded' AND NEW.invoice_number IS NOT NULL AND NEW.credit_note_number IS NULL
BEGIN
    INSERT INTO shop_invoice_sequences (environment, kind, year, last_number)
    VALUES (NEW.environment, 'credit_note', CAST(strftime('%Y', 'now') AS INTEGER), 1)
    ON CONFLICT(environment, kind, year) DO UPDATE SET last_number = last_number + 1;
    UPDATE shop_orders
    SET credit_note_number = printf('D%04d%05d', CAST(strftime('%Y', 'now') AS INTEGER),
            (SELECT last_number FROM shop_invoice_sequences
             WHERE environment = NEW.environment AND kind = 'credit_note'
               AND year = CAST(strftime('%Y', 'now') AS INTEGER))),
        credit_note_issued_at = date('now'),
        credit_note_email_status = 'pending'
    WHERE id = NEW.id AND credit_note_number IS NULL;
END;
