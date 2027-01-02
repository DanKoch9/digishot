CREATE TABLE shop_discount_codes (
    environment TEXT NOT NULL,
    code TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('fixed', 'percent')),
    value INTEGER NOT NULL CHECK (value BETWEEN 1 AND CASE kind WHEN 'percent' THEN 100 ELSE 999999 END),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    PRIMARY KEY (environment, code)
);

-- price_cents remains the camera price actually charged.
ALTER TABLE shop_orders ADD COLUMN discount_code TEXT;
ALTER TABLE shop_orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0);
