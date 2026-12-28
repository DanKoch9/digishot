ALTER TABLE shop_orders ADD COLUMN billing_street TEXT;
ALTER TABLE shop_orders ADD COLUMN billing_city TEXT;
ALTER TABLE shop_orders ADD COLUMN billing_postal_code TEXT;
ALTER TABLE shop_orders ADD COLUMN billing_country TEXT;

DROP TRIGGER trg_shop_invoice_immutable;
CREATE TRIGGER trg_shop_invoice_immutable BEFORE UPDATE OF
    invoice_number, invoice_issued_at, name, email, phone, street, city, postal_code,
    billing_street, billing_city, billing_postal_code, billing_country,
    variant, price_cents, shipping_cents, payment_method, variable_symbol, language,
    packeta_point_id, packeta_point_name ON shop_orders
WHEN OLD.invoice_number IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'ISSUED_INVOICE_IMMUTABLE');
END;
