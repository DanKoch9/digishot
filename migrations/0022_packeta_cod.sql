-- Rebuild the payment method constraint without replacing orders or their foreign keys.
DROP INDEX idx_shop_orders_stripe_expiry;
DROP TRIGGER trg_shop_release_stripe_stock;
DROP TRIGGER trg_shop_order_credit_note;
DROP TRIGGER trg_shop_invoice_immutable;

ALTER TABLE shop_orders RENAME COLUMN payment_method TO old_payment_method;
ALTER TABLE shop_orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (payment_method IN ('bank_transfer', 'stripe', 'cod'))
        CHECK (payment_method != 'cod' OR (packeta_point_id != '' AND (price_cents + shipping_cents) % 100 = 0));
UPDATE shop_orders SET payment_method = old_payment_method WHERE old_payment_method != 'bank_transfer';
ALTER TABLE shop_orders DROP COLUMN old_payment_method;

CREATE INDEX idx_shop_orders_stripe_expiry ON shop_orders(environment, stripe_expires_at, id)
    WHERE payment_method = 'stripe' AND status = 'awaiting_payment';

CREATE TRIGGER trg_shop_release_unshipped_stock AFTER UPDATE OF status ON shop_orders
WHEN OLD.payment_method IN ('stripe', 'cod') AND OLD.status = 'awaiting_payment' AND NEW.status = 'cancelled'
BEGIN
    INSERT INTO shop_stock_history (variant, reason, quantity_before, quantity_after, order_id)
        SELECT variant, 'cancelled', quantity, quantity + 1, OLD.id FROM shop_stock WHERE variant = OLD.variant;
END;

CREATE TRIGGER trg_shop_order_credit_note AFTER UPDATE OF stripe_refund_status, credit_note_issued_at ON shop_orders
WHEN NEW.invoice_number IS NOT NULL AND NEW.credit_note_number IS NULL AND
    ((NEW.payment_method = 'stripe' AND NEW.stripe_refund_status = 'succeeded') OR
     (NEW.payment_method IN ('bank_transfer', 'cod') AND NEW.credit_note_issued_at IS NOT NULL))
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

CREATE TRIGGER trg_shop_invoice_immutable BEFORE UPDATE OF
    invoice_number, invoice_issued_at, name, email, phone, street, city, postal_code, country,
    variant, price_cents, shipping_cents, payment_method, variable_symbol, language,
    packeta_point_id, packeta_point_name ON shop_orders
WHEN OLD.invoice_number IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'ISSUED_INVOICE_IMMUTABLE');
END;
