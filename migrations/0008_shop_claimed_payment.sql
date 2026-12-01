-- Rebuild the status constraints while keeping foreign keys active and preserving issued payment references.
CREATE TABLE shop_orders_new (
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
        CHECK (status IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped', 'cancelled')),
    environment TEXT NOT NULL CHECK (environment IN ('production', 'preview', 'local')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    language TEXT NOT NULL DEFAULT 'cz' CHECK (language IN ('cz', 'en'))
);

CREATE TABLE shop_order_notifications_new (
    order_id INTEGER PRIMARY KEY REFERENCES shop_orders_new(id),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'uncertain', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    claim_token TEXT,
    claimed_at INTEGER,
    provider_message_id TEXT,
    error_code TEXT
);

CREATE TABLE shop_customer_notifications_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES shop_orders_new(id),
    step TEXT NOT NULL CHECK (step IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped')),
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

-- Carry forward the high-water marks even if old rows were deleted.
INSERT INTO sqlite_sequence (name, seq)
    SELECT name || '_new', seq FROM sqlite_sequence WHERE name IN ('shop_orders', 'shop_customer_notifications');

-- Legacy checkout stored an empty prefix and a 10-digit symbol only after the customer reported payment.
INSERT INTO shop_orders_new
    SELECT id, request_id, receipt_hash, variant, name, email, phone, street, city, postal_code, country,
        note, price_cents, shipping_cents, iban, recipient, message_template, vs_prefix, variable_symbol,
        constant_symbol, specific_symbol, due_date,
        CASE WHEN status = 'awaiting_payment' AND vs_prefix = '' AND length(variable_symbol) = 10
            THEN 'claimed_payment' ELSE status END,
        environment, created_at, updated_at, language
    FROM shop_orders;

INSERT INTO shop_order_notifications_new
    SELECT order_id, status, attempts, next_attempt_at, claim_token, claimed_at, provider_message_id, error_code
    FROM shop_order_notifications;

INSERT INTO shop_customer_notifications_new
    SELECT n.id, n.order_id,
        CASE WHEN n.step = 'awaiting_payment' AND o.status = 'claimed_payment' THEN 'claimed_payment' ELSE n.step END,
        n.status, n.attempts, n.next_attempt_at, n.claim_token, n.claimed_at, n.provider_message_id, n.error_code
    FROM shop_customer_notifications n JOIN shop_orders_new o ON o.id = n.order_id;

DROP TABLE shop_customer_notifications;
DROP TABLE shop_order_notifications;
DROP TABLE shop_orders;

ALTER TABLE shop_orders_new RENAME TO shop_orders;
ALTER TABLE shop_order_notifications_new RENAME TO shop_order_notifications;
ALTER TABLE shop_customer_notifications_new RENAME TO shop_customer_notifications;

CREATE INDEX IF NOT EXISTS idx_shop_orders_created ON shop_orders(id DESC);
CREATE INDEX IF NOT EXISTS idx_shop_notifications_due ON shop_order_notifications(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_shop_customer_notifications_due ON shop_customer_notifications(status, next_attempt_at);

CREATE TRIGGER IF NOT EXISTS trg_shop_order_created AFTER INSERT ON shop_orders
BEGIN
    UPDATE shop_orders SET variable_symbol = printf('%07d', NEW.id) WHERE id = NEW.id AND NEW.variable_symbol IS NULL;
    INSERT INTO shop_order_notifications (order_id) VALUES (NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_order_created AFTER INSERT ON shop_orders
WHEN NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped')
BEGIN
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, NEW.status);
END;

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_status_changed AFTER UPDATE OF status ON shop_orders
WHEN NEW.status != OLD.status
BEGIN
    UPDATE shop_customer_notifications SET status = 'skipped', error_code = 'STATUS_SUPERSEDED'
        WHERE order_id = NEW.id AND step != NEW.status AND status = 'pending';
    INSERT INTO shop_customer_notifications (order_id, step)
        SELECT NEW.id, NEW.status WHERE NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped')
        ON CONFLICT(order_id, step) DO NOTHING;
END;
