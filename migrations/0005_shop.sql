-- The shop is separate from historical waitlist signups and marketing consent.
CREATE TABLE IF NOT EXISTS shop_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    price_cents INTEGER NOT NULL DEFAULT 149000 CHECK (price_cents BETWEEN 100 AND 99999900),
    shipping_cents INTEGER NOT NULL DEFAULT 0 CHECK (shipping_cents BETWEEN 0 AND 9999900),
    iban TEXT NOT NULL DEFAULT '',
    recipient TEXT NOT NULL DEFAULT '',
    message_template TEXT NOT NULL DEFAULT 'DIGISHOT {vs}',
    due_days INTEGER NOT NULL DEFAULT 7 CHECK (due_days BETWEEN 1 AND 30),
    vs_prefix TEXT NOT NULL DEFAULT '',
    constant_symbol TEXT NOT NULL DEFAULT '',
    specific_symbol TEXT NOT NULL DEFAULT ''
);
INSERT INTO shop_settings (id) VALUES (1) ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS shop_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id <= 9999999),
    request_id TEXT NOT NULL UNIQUE,
    receipt_hash TEXT NOT NULL,
    variant TEXT NOT NULL CHECK (variant IN ('blush', 'white', 'brown', 'purple', 'black')),
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    street TEXT NOT NULL,
    city TEXT NOT NULL,
    postal_code TEXT NOT NULL,
    country TEXT NOT NULL CHECK (country = 'CZ'),
    note TEXT NOT NULL DEFAULT '',
    price_cents INTEGER NOT NULL,
    shipping_cents INTEGER NOT NULL,
    iban TEXT NOT NULL,
    recipient TEXT NOT NULL,
    message_template TEXT NOT NULL,
    vs_prefix TEXT NOT NULL,
    variable_symbol TEXT UNIQUE,
    constant_symbol TEXT NOT NULL,
    specific_symbol TEXT NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'awaiting_payment'
        CHECK (status IN ('awaiting_payment', 'paid', 'shipped', 'cancelled')),
    environment TEXT NOT NULL CHECK (environment IN ('production', 'preview', 'local')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_shop_orders_created ON shop_orders(id DESC);

CREATE TABLE IF NOT EXISTS shop_order_notifications (
    order_id INTEGER PRIMARY KEY REFERENCES shop_orders(id),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'uncertain', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    claim_token TEXT,
    claimed_at INTEGER,
    provider_message_id TEXT,
    error_code TEXT
);
CREATE INDEX IF NOT EXISTS idx_shop_notifications_due ON shop_order_notifications(status, next_attempt_at);

-- Order, payment reference and notification commit together, including retries.
CREATE TRIGGER IF NOT EXISTS trg_shop_order_created AFTER INSERT ON shop_orders
BEGIN
    UPDATE shop_orders SET variable_symbol = NEW.vs_prefix || printf('%07d', NEW.id) WHERE id = NEW.id;
    INSERT INTO shop_order_notifications (order_id) VALUES (NEW.id);
END;
