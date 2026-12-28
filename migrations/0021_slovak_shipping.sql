-- Every existing order was constrained to CZ.
ALTER TABLE shop_orders DROP COLUMN country;
ALTER TABLE shop_orders ADD COLUMN country TEXT NOT NULL DEFAULT 'CZ' CHECK (country IN ('CZ', 'SK'));

DROP TRIGGER trg_shop_invoice_immutable;
CREATE TRIGGER trg_shop_invoice_immutable BEFORE UPDATE OF
    invoice_number, invoice_issued_at, name, email, phone, street, city, postal_code, country,
    variant, price_cents, shipping_cents, payment_method, variable_symbol, language,
    packeta_point_id, packeta_point_name ON shop_orders
WHEN OLD.invoice_number IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'ISSUED_INVOICE_IMMUTABLE');
END;
