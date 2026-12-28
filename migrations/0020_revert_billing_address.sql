-- Refuse to discard customer data if a checkout used the short-lived billing fields.
CREATE TABLE billing_rollback_guard (billing_orders INTEGER CHECK (billing_orders = 0));
INSERT INTO billing_rollback_guard
SELECT EXISTS (
    SELECT 1 FROM shop_orders WHERE billing_street IS NOT NULL OR billing_city IS NOT NULL
        OR billing_postal_code IS NOT NULL OR billing_country IS NOT NULL
);
DROP TABLE billing_rollback_guard;

DROP TRIGGER trg_shop_invoice_immutable;
ALTER TABLE shop_orders DROP COLUMN billing_street;
ALTER TABLE shop_orders DROP COLUMN billing_city;
ALTER TABLE shop_orders DROP COLUMN billing_postal_code;
ALTER TABLE shop_orders DROP COLUMN billing_country;

CREATE TRIGGER trg_shop_invoice_immutable BEFORE UPDATE OF
    invoice_number, invoice_issued_at, name, email, phone, street, city, postal_code,
    variant, price_cents, shipping_cents, payment_method, variable_symbol, language,
    packeta_point_id, packeta_point_name ON shop_orders
WHEN OLD.invoice_number IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'ISSUED_INVOICE_IMMUTABLE');
END;
