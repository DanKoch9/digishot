-- DigiShot fresh Cloudflare D1 / SQLite schema.
-- Existing databases must apply the numbered migrations.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS waitlist_signups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT,
    phone TEXT,
    variant TEXT DEFAULT 'blush',
    discount_code TEXT DEFAULT 'DROP20',
    vip_number INTEGER,
    source TEXT DEFAULT 'hero',
    ip_country TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    confirm_sent INTEGER NOT NULL DEFAULT 0 CHECK (confirm_sent IN (0, 1))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_signups_email
ON waitlist_signups(email COLLATE NOCASE);

CREATE INDEX IF NOT EXISTS idx_waitlist_signups_created_at
ON waitlist_signups(created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_signups_vip_number
ON waitlist_signups(vip_number);

CREATE INDEX IF NOT EXISTS idx_waitlist_signups_source_variant
ON waitlist_signups(source, variant);

CREATE TABLE IF NOT EXISTS email_campaigns (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    html TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'preparing'
        CHECK (status IN ('preparing', 'ready', 'sending', 'submitted', 'uncertain')),
    segment_id TEXT,
    broadcast_id TEXT,
    cursor INTEGER NOT NULL DEFAULT 0,
    eligible INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    lock_token TEXT,
    locked_until INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS email_campaign_recipients (
    campaign_id TEXT NOT NULL REFERENCES email_campaigns(id) ON DELETE CASCADE,
    signup_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    PRIMARY KEY (campaign_id, signup_id),
    UNIQUE (campaign_id, email)
);

CREATE TABLE IF NOT EXISTS email_campaign_deliveries (
    id INTEGER PRIMARY KEY,
    campaign_id TEXT NOT NULL REFERENCES email_campaigns(id) ON DELETE CASCADE,
    signup_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'uncertain', 'skipped')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    claim_token TEXT,
    claimed_at INTEGER,
    unsubscribe_token TEXT UNIQUE,
    provider_message_id TEXT,
    error_code TEXT,
    UNIQUE (campaign_id, signup_id),
    FOREIGN KEY (campaign_id, signup_id)
        REFERENCES email_campaign_recipients(campaign_id, signup_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_campaign_delivery_due
ON email_campaign_deliveries(status, next_attempt_at, id);

CREATE INDEX IF NOT EXISTS idx_campaign_delivery_campaign
ON email_campaign_deliveries(campaign_id, status);

CREATE TABLE IF NOT EXISTS email_campaign_unsubscribes (
    email TEXT PRIMARY KEY COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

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

CREATE TABLE IF NOT EXISTS shop_discount_codes (
    environment TEXT NOT NULL,
    code TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('fixed', 'percent')),
    value INTEGER NOT NULL CHECK (value BETWEEN 1 AND CASE kind WHEN 'percent' THEN 100 ELSE 999999 END),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    PRIMARY KEY (environment, code)
);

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
    environment TEXT NOT NULL CHECK (environment IN ('production', 'preview', 'local')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    language TEXT NOT NULL DEFAULT 'cz' CHECK (language IN ('cz', 'en')),
    stripe_session_id TEXT,
    stripe_expires_at INTEGER,
    stripe_payment_intent_id TEXT,
    stripe_refunded_cents INTEGER NOT NULL DEFAULT 0,
    stripe_disputed INTEGER NOT NULL DEFAULT 0,
    stripe_refund_requested_at INTEGER,
    stripe_refund_status TEXT CHECK (stripe_refund_status IN ('pending', 'succeeded', 'failed')),
    stripe_reconcile_after INTEGER NOT NULL DEFAULT 0,
    packeta_point_id TEXT NOT NULL DEFAULT '',
    packeta_point_name TEXT NOT NULL DEFAULT '',
    packeta_packet_id TEXT,
    packeta_barcode TEXT,
    packeta_status TEXT CHECK (packeta_status IN ('pending', 'creating', 'created', 'failed', 'uncertain')),
    packeta_error TEXT,
    packeta_claimed_at INTEGER,
    invoice_number TEXT,
    invoice_issued_at TEXT,
    credit_note_number TEXT,
    credit_note_issued_at TEXT,
    terms_version TEXT NOT NULL DEFAULT '2026-12-07',
    packeta_exported_at TEXT,
    sale_date TEXT,
    delivery_date TEXT,
    proof_issued_at TEXT,
    country TEXT NOT NULL DEFAULT 'CZ' CHECK (country IN ('CZ', 'SK')),
    payment_method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (payment_method IN ('bank_transfer', 'stripe', 'cod'))
        CHECK (payment_method != 'cod' OR (packeta_point_id != '' AND (price_cents + shipping_cents) % 100 = 0)),
    status TEXT NOT NULL DEFAULT 'awaiting_payment'
        CHECK (status IN ('awaiting_payment', 'claimed_payment', 'paid', 'cancelled')),
    discount_code TEXT,
    discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0)
);
CREATE INDEX IF NOT EXISTS idx_shop_orders_created ON shop_orders(id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_orders_stripe_session ON shop_orders(stripe_session_id)
    WHERE stripe_session_id IS NOT NULL;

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
    UPDATE shop_orders SET variable_symbol = printf('%07d', NEW.id) WHERE id = NEW.id AND NEW.variable_symbol IS NULL;
    INSERT INTO shop_order_notifications (order_id) VALUES (NEW.id);
END;

CREATE TABLE IF NOT EXISTS shop_customer_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    step TEXT NOT NULL CHECK (step IN ('awaiting_payment', 'claimed_payment', 'paid', 'invoice', 'credit_note', 'proof')),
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

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_order_created AFTER INSERT ON shop_orders
WHEN NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid')
BEGIN
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, NEW.status);
END;

CREATE TRIGGER IF NOT EXISTS trg_shop_customer_status_changed AFTER UPDATE OF status ON shop_orders
WHEN NEW.status != OLD.status
BEGIN
    UPDATE shop_customer_notifications SET status = 'skipped', error_code = 'STATUS_SUPERSEDED'
        WHERE order_id = NEW.id AND step != NEW.status AND step NOT IN ('paid', 'invoice', 'credit_note', 'proof') AND status = 'pending';
    INSERT INTO shop_customer_notifications (order_id, step)
        SELECT NEW.id, NEW.status WHERE NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid')
        ON CONFLICT(order_id, step) DO NOTHING;
END;

CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
    environment TEXT NOT NULL CHECK (environment IN ('production', 'preview', 'local')),
    origin TEXT NOT NULL,
    credential_hash TEXT NOT NULL CHECK (length(credential_hash) = 64),
    expires_at INTEGER NOT NULL CHECK (typeof(expires_at) = 'integer' AND expires_at > 0)
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expiry ON admin_sessions(expires_at);

CREATE TABLE IF NOT EXISTS shop_stock (
    variant TEXT PRIMARY KEY NOT NULL CHECK (variant IN ('blush', 'white', 'brown', 'purple', 'black')),
    quantity INTEGER NOT NULL DEFAULT 0
        CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN -9007199254740991 AND 9007199254740991),
    version INTEGER NOT NULL DEFAULT 0
);

INSERT INTO shop_stock (variant) VALUES ('blush'), ('white'), ('brown'), ('purple'), ('black')
    ON CONFLICT(variant) DO NOTHING;

CREATE TABLE IF NOT EXISTS shop_stock_history (
    id INTEGER PRIMARY KEY,
    variant TEXT NOT NULL REFERENCES shop_stock(variant),
    reason TEXT NOT NULL CHECK (reason IN ('opening', 'order', 'cancelled', 'restock', 'set')),
    quantity_before INTEGER,
    quantity_after INTEGER NOT NULL,
    order_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO shop_stock_history (variant, reason, quantity_after)
    SELECT variant, 'opening', quantity FROM shop_stock
    WHERE NOT EXISTS (SELECT 1 FROM shop_stock_history);

CREATE TRIGGER trg_shop_apply_stock_change AFTER INSERT ON shop_stock_history
WHEN NEW.reason != 'opening'
BEGIN
    UPDATE shop_stock SET quantity = NEW.quantity_after,
        version = version + (NEW.reason IN ('restock', 'set'))
    WHERE variant = NEW.variant;
END;

-- Previously issued payment drafts may already be paid and can take stock below zero.
CREATE TRIGGER IF NOT EXISTS trg_shop_order_stock AFTER INSERT ON shop_orders
BEGIN
    SELECT RAISE(ABORT, 'SHOP_OUT_OF_STOCK')
    WHERE NEW.status != 'claimed_payment' AND NOT EXISTS (
        SELECT 1 FROM shop_stock WHERE variant = NEW.variant AND quantity > 0
    );
    INSERT INTO shop_stock_history (variant, reason, quantity_before, quantity_after, order_id)
        SELECT variant, 'order', quantity, quantity - 1, NEW.id FROM shop_stock WHERE variant = NEW.variant;
END;

CREATE INDEX idx_shop_orders_stripe_refund_pending ON shop_orders(environment, stripe_reconcile_after, id)
    WHERE stripe_refund_status = 'pending';

CREATE UNIQUE INDEX idx_shop_orders_stripe_payment_intent ON shop_orders(stripe_payment_intent_id)
    WHERE stripe_payment_intent_id IS NOT NULL;

CREATE INDEX idx_shop_orders_stripe_expiry ON shop_orders(environment, stripe_expires_at, id)
    WHERE payment_method = 'stripe' AND status = 'awaiting_payment';

CREATE TRIGGER trg_shop_release_cancelled_stock AFTER UPDATE OF status ON shop_orders
WHEN OLD.payment_method IN ('stripe', 'cod') AND OLD.status = 'awaiting_payment' AND NEW.status = 'cancelled'
BEGIN
    INSERT INTO shop_stock_history (variant, reason, quantity_before, quantity_after, order_id)
        SELECT variant, 'cancelled', quantity, quantity + 1, OLD.id FROM shop_stock WHERE variant = OLD.variant;
END;

CREATE UNIQUE INDEX idx_shop_orders_packeta_packet ON shop_orders(packeta_packet_id)
    WHERE packeta_packet_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS shop_invoice_sequences (
    environment TEXT NOT NULL CHECK (environment IN ('production', 'preview', 'local')),
    kind TEXT NOT NULL CHECK (kind IN ('invoice', 'credit_note')),
    year INTEGER NOT NULL CHECK (typeof(year) = 'integer' AND year BETWEEN 2025 AND 2100),
    last_number INTEGER NOT NULL DEFAULT 0 CHECK (typeof(last_number) = 'integer' AND last_number >= 0),
    PRIMARY KEY (environment, kind, year)
);

CREATE UNIQUE INDEX idx_shop_orders_invoice_number ON shop_orders(environment, invoice_number)
    WHERE invoice_number IS NOT NULL;
CREATE UNIQUE INDEX idx_shop_orders_credit_note_number ON shop_orders(environment, credit_note_number)
    WHERE credit_note_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS shop_invoice_files (
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
    kind TEXT NOT NULL CHECK (kind IN ('invoice', 'credit_note', 'proof')),
    pdf BLOB NOT NULL,
    PRIMARY KEY (order_id, kind)
);

-- Prague changes between CET and CEST at 01:00 UTC on the last Sundays of March and October.
CREATE VIEW IF NOT EXISTS shop_business_date AS
SELECT date('now', CASE WHEN datetime('now') >= datetime('now','start of year','+3 months','-7 days','weekday 0','+1 hour')
                         AND datetime('now') < datetime('now','start of year','+10 months','-7 days','weekday 0','+1 hour')
                    THEN '+2 hours' ELSE '+1 hour' END) AS today;

CREATE TRIGGER trg_shop_purchase_proof AFTER UPDATE OF proof_issued_at ON shop_orders
WHEN OLD.proof_issued_at IS NULL AND NEW.proof_issued_at IS NOT NULL
BEGIN
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, 'proof');
END;

CREATE TRIGGER trg_shop_purchase_dates_immutable BEFORE UPDATE OF sale_date, delivery_date, proof_issued_at ON shop_orders
WHEN (OLD.sale_date IS NOT NULL AND NEW.sale_date IS NOT OLD.sale_date) OR OLD.delivery_date IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'ISSUED_PURCHASE_DATES_IMMUTABLE');
END;

CREATE TRIGGER trg_shop_order_invoice AFTER UPDATE OF status, invoice_issued_at ON shop_orders
WHEN NEW.invoice_number IS NULL AND (
    (NEW.status = 'paid' AND OLD.status != 'paid') OR
    (NEW.status = OLD.status AND NEW.invoice_issued_at IS NOT NULL AND
        (NEW.status = 'paid' OR (NEW.payment_method = 'cod' AND NEW.status = 'awaiting_payment'
            AND NEW.packeta_exported_at IS NOT NULL AND NEW.delivery_date IS NOT NULL))))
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
    -- Normal payment emails already include the invoice.
    INSERT INTO shop_customer_notifications (order_id, step)
        SELECT NEW.id, 'invoice' WHERE NEW.status = OLD.status;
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

-- The source of an issued document and its CSV row must remain stable.
CREATE TRIGGER trg_shop_invoice_immutable BEFORE UPDATE OF
    invoice_number, invoice_issued_at, name, email, phone, street, city, postal_code, country,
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
