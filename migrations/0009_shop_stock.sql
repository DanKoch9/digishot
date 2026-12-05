CREATE TABLE IF NOT EXISTS shop_stock (
    variant TEXT PRIMARY KEY NOT NULL CHECK (variant IN ('blush', 'white', 'brown', 'purple', 'black')),
    quantity INTEGER NOT NULL DEFAULT 0
        CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN -9007199254740991 AND 9007199254740991),
    version INTEGER NOT NULL DEFAULT 0
);

INSERT INTO shop_stock (variant) VALUES ('blush'), ('white'), ('brown'), ('purple'), ('black')
    ON CONFLICT(variant) DO NOTHING;

-- Previously issued payment drafts may already be paid and can take stock below zero.
CREATE TRIGGER IF NOT EXISTS trg_shop_order_stock AFTER INSERT ON shop_orders
BEGIN
    SELECT RAISE(ABORT, 'SHOP_OUT_OF_STOCK')
    WHERE NEW.status != 'claimed_payment' AND NOT EXISTS (
        SELECT 1 FROM shop_stock WHERE variant = NEW.variant AND quantity > 0
    );
    UPDATE shop_stock SET quantity = quantity - 1 WHERE variant = NEW.variant;
END;
