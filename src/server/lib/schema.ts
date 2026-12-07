/** Fresh-database bootstrap only. Existing D1 databases must apply all numbered migrations.
 * Kept equivalent to schema.sql; no request-time ALTER, scans, or legacy backfill.
 * D1 enforces foreign keys without a request-time PRAGMA.
 */
export const BOOTSTRAP_STATEMENTS: readonly string[] = [
    `CREATE TABLE IF NOT EXISTS waitlist_signups (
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
);`,

    `CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_signups_email
ON waitlist_signups(email COLLATE NOCASE);`,

    `CREATE INDEX IF NOT EXISTS idx_waitlist_signups_created_at
ON waitlist_signups(created_at DESC);`,

    `CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_signups_vip_number
ON waitlist_signups(vip_number);`,

    `CREATE INDEX IF NOT EXISTS idx_waitlist_signups_source_variant
ON waitlist_signups(source, variant);`,

    `CREATE TABLE IF NOT EXISTS waitlist_stats (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    rows_added INTEGER NOT NULL DEFAULT 0 CHECK (rows_added >= 0),
    rows_deleted INTEGER NOT NULL DEFAULT 0 CHECK (rows_deleted >= 0),
    CHECK (rows_deleted <= rows_added)
);`,

    `-- Fresh database counters. Existing databases are seeded by migration 0002.
INSERT INTO waitlist_stats (id, rows_added, rows_deleted)
VALUES (1, 0, 0)
ON CONFLICT(id) DO NOTHING;`,

    `CREATE TRIGGER IF NOT EXISTS trg_waitlist_signups_insert_stats
AFTER INSERT ON waitlist_signups
BEGIN
    UPDATE waitlist_stats SET rows_added = rows_added + 1 WHERE id = 1;
END;`,

    `CREATE TRIGGER IF NOT EXISTS trg_waitlist_signups_delete_stats
AFTER DELETE ON waitlist_signups
BEGIN
    UPDATE waitlist_stats SET rows_deleted = rows_deleted + 1 WHERE id = 1;
END;`,

    `CREATE TABLE IF NOT EXISTS waitlist_confirmation_outbox (
    id INTEGER PRIMARY KEY,
    signup_id INTEGER NOT NULL UNIQUE REFERENCES waitlist_signups(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'uncertain', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0
        CHECK (typeof(attempts) = 'integer' AND attempts BETWEEN 0 AND 5),
    next_attempt_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000)
        CHECK (typeof(next_attempt_at) = 'integer' AND next_attempt_at >= 0),
    claim_token TEXT
        CHECK (claim_token IS NULL OR (length(trim(claim_token)) BETWEEN 1 AND 128)),
    claimed_at INTEGER
        CHECK (claimed_at IS NULL OR (typeof(claimed_at) = 'integer' AND claimed_at >= 0)),
    provider_message_id TEXT
        CHECK (provider_message_id IS NULL OR length(trim(provider_message_id)) BETWEEN 1 AND 512),
    error_code TEXT
        CHECK (error_code IS NULL OR (length(error_code) BETWEEN 1 AND 64
            AND error_code NOT GLOB '*[^A-Za-z0-9_-]*')),
    CHECK (status NOT IN ('sending', 'sent', 'uncertain')
        OR (attempts >= 1 AND claim_token IS NOT NULL AND claimed_at IS NOT NULL)),
    CHECK (status != 'sent' OR provider_message_id IS NOT NULL)
);`,

    `CREATE INDEX IF NOT EXISTS idx_confirmation_due
ON waitlist_confirmation_outbox(next_attempt_at, id)
WHERE status = 'pending' AND attempts < 5;`,

    `CREATE INDEX IF NOT EXISTS idx_confirmation_stale
ON waitlist_confirmation_outbox(claimed_at, id)
WHERE status = 'sending';`,

    `-- Only signups inserted after this trigger is installed receive a job.
CREATE TRIGGER IF NOT EXISTS trg_waitlist_signups_confirmation
AFTER INSERT ON waitlist_signups
BEGIN
    INSERT INTO waitlist_confirmation_outbox (signup_id) VALUES (NEW.id);
END;`,

    `CREATE TRIGGER IF NOT EXISTS trg_waitlist_confirm_sent_insert_guard
BEFORE INSERT ON waitlist_signups
WHEN NEW.confirm_sent != 0
BEGIN
    SELECT RAISE(ABORT, 'confirm_sent must agree with the confirmation outbox');
END;`,

    `CREATE TRIGGER IF NOT EXISTS trg_waitlist_confirm_sent_update_guard
BEFORE UPDATE OF confirm_sent ON waitlist_signups
WHEN NEW.confirm_sent != CASE WHEN EXISTS (
    SELECT 1 FROM waitlist_confirmation_outbox
    WHERE signup_id = NEW.id AND status = 'sent'
) THEN 1 ELSE 0 END
BEGIN
    SELECT RAISE(ABORT, 'confirm_sent must agree with the confirmation outbox');
END;`,

    `CREATE TRIGGER IF NOT EXISTS trg_confirmation_signup_reference_guard
BEFORE UPDATE OF signup_id ON waitlist_confirmation_outbox
WHEN NEW.signup_id != OLD.signup_id
BEGIN
    SELECT RAISE(ABORT, 'confirmation signup reference is immutable');
END;`,

    `CREATE TRIGGER IF NOT EXISTS trg_confirmation_insert_flag
AFTER INSERT ON waitlist_confirmation_outbox
BEGIN
    UPDATE waitlist_signups
    SET confirm_sent = CASE WHEN NEW.status = 'sent' THEN 1 ELSE 0 END
    WHERE id = NEW.signup_id;
END;`,

    `CREATE TRIGGER IF NOT EXISTS trg_confirmation_update_flag
AFTER UPDATE OF status ON waitlist_confirmation_outbox
BEGIN
    UPDATE waitlist_signups
    SET confirm_sent = CASE WHEN NEW.status = 'sent' THEN 1 ELSE 0 END
    WHERE id = NEW.signup_id;
END;`,

    `CREATE TRIGGER IF NOT EXISTS trg_confirmation_delete_flag
AFTER DELETE ON waitlist_confirmation_outbox
BEGIN
    UPDATE waitlist_signups SET confirm_sent = 0 WHERE id = OLD.signup_id;
END;`,

    `-- Marketing campaigns are separate from transactional signup confirmations.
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
);`,

    `CREATE TABLE IF NOT EXISTS email_campaign_recipients (
    campaign_id TEXT NOT NULL REFERENCES email_campaigns(id) ON DELETE CASCADE,
    signup_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    PRIMARY KEY (campaign_id, signup_id),
    UNIQUE (campaign_id, email)
);`,

    `CREATE TABLE IF NOT EXISTS email_campaign_deliveries (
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
);`,

    `CREATE INDEX IF NOT EXISTS idx_campaign_delivery_due
ON email_campaign_deliveries(status, next_attempt_at, id);`,

    `CREATE INDEX IF NOT EXISTS idx_campaign_delivery_campaign
ON email_campaign_deliveries(campaign_id, status);`,

    `CREATE TABLE IF NOT EXISTS email_campaign_unsubscribes (
    email TEXT PRIMARY KEY COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);`,

    `-- The shop is separate from historical waitlist signups and marketing consent.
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
);`,

    `INSERT INTO shop_settings (id) VALUES (1) ON CONFLICT(id) DO NOTHING;`,

    `CREATE TABLE IF NOT EXISTS shop_orders (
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
    language TEXT NOT NULL DEFAULT 'cz' CHECK (language IN ('cz', 'en')),
    payment_method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (payment_method IN ('bank_transfer', 'stripe')),
    stripe_session_id TEXT,
    stripe_expires_at INTEGER,
    stripe_payment_intent_id TEXT,
    stripe_refunded_cents INTEGER NOT NULL DEFAULT 0,
    stripe_disputed INTEGER NOT NULL DEFAULT 0,
    stripe_refund_requested_at INTEGER,
    stripe_refund_status TEXT CHECK (stripe_refund_status IN ('pending', 'succeeded', 'failed')),
    stripe_reconcile_after INTEGER NOT NULL DEFAULT 0
);`,

    `CREATE INDEX IF NOT EXISTS idx_shop_orders_created ON shop_orders(id DESC);`,

    `CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_orders_stripe_session ON shop_orders(stripe_session_id)
    WHERE stripe_session_id IS NOT NULL;`,

    `CREATE TABLE IF NOT EXISTS shop_order_notifications (
    order_id INTEGER PRIMARY KEY REFERENCES shop_orders(id),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'sent', 'uncertain', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    claim_token TEXT,
    claimed_at INTEGER,
    provider_message_id TEXT,
    error_code TEXT
);`,

    `CREATE INDEX IF NOT EXISTS idx_shop_notifications_due ON shop_order_notifications(status, next_attempt_at);`,

    `-- Order, payment reference and notification commit together, including retries.
CREATE TRIGGER IF NOT EXISTS trg_shop_order_created AFTER INSERT ON shop_orders
BEGIN
    UPDATE shop_orders SET variable_symbol = printf('%07d', NEW.id) WHERE id = NEW.id AND NEW.variable_symbol IS NULL;
    INSERT INTO shop_order_notifications (order_id) VALUES (NEW.id);
END;`,

    `CREATE TABLE IF NOT EXISTS shop_customer_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES shop_orders(id),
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
);`,

    `CREATE INDEX IF NOT EXISTS idx_shop_customer_notifications_due ON shop_customer_notifications(status, next_attempt_at);`,

    `CREATE TRIGGER IF NOT EXISTS trg_shop_customer_order_created AFTER INSERT ON shop_orders
WHEN NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped')
BEGIN
    INSERT INTO shop_customer_notifications (order_id, step) VALUES (NEW.id, NEW.status);
END;`,

    `CREATE TRIGGER IF NOT EXISTS trg_shop_customer_status_changed AFTER UPDATE OF status ON shop_orders
WHEN NEW.status != OLD.status
BEGIN
    UPDATE shop_customer_notifications SET status = 'skipped', error_code = 'STATUS_SUPERSEDED'
        WHERE order_id = NEW.id AND step != NEW.status AND status = 'pending';
    INSERT INTO shop_customer_notifications (order_id, step)
        SELECT NEW.id, NEW.status WHERE NEW.status IN ('awaiting_payment', 'claimed_payment', 'paid', 'shipped')
        ON CONFLICT(order_id, step) DO NOTHING;
END;`,
    `CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
    environment TEXT NOT NULL CHECK (environment IN ('production', 'preview', 'local')),
    origin TEXT NOT NULL,
    credential_hash TEXT NOT NULL CHECK (length(credential_hash) = 64),
    expires_at INTEGER NOT NULL CHECK (typeof(expires_at) = 'integer' AND expires_at > 0)
);`,
    `CREATE INDEX IF NOT EXISTS idx_admin_sessions_expiry ON admin_sessions(expires_at);`,

    `CREATE TABLE IF NOT EXISTS shop_stock (
    variant TEXT PRIMARY KEY NOT NULL CHECK (variant IN ('blush', 'white', 'brown', 'purple', 'black')),
    quantity INTEGER NOT NULL DEFAULT 0
        CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN -9007199254740991 AND 9007199254740991),
    version INTEGER NOT NULL DEFAULT 0
);`,

    `INSERT INTO shop_stock (variant) VALUES ('blush'), ('white'), ('brown'), ('purple'), ('black')
    ON CONFLICT(variant) DO NOTHING;`,

    // Previously issued payment drafts may already be paid and can take stock below zero.
    `CREATE TRIGGER IF NOT EXISTS trg_shop_order_stock AFTER INSERT ON shop_orders
BEGIN
    SELECT RAISE(ABORT, 'SHOP_OUT_OF_STOCK')
    WHERE NEW.status != 'claimed_payment' AND NOT EXISTS (
        SELECT 1 FROM shop_stock WHERE variant = NEW.variant AND quantity > 0
    );
    UPDATE shop_stock SET quantity = quantity - 1 WHERE variant = NEW.variant;
END;`,
    `CREATE INDEX idx_shop_orders_stripe_refund_pending ON shop_orders(environment, stripe_reconcile_after, id)
    WHERE stripe_refund_status = 'pending';`,
    `CREATE UNIQUE INDEX idx_shop_orders_stripe_payment_intent ON shop_orders(stripe_payment_intent_id)
    WHERE stripe_payment_intent_id IS NOT NULL;`,
    `CREATE INDEX idx_shop_orders_stripe_expiry ON shop_orders(environment, stripe_expires_at, id)
    WHERE payment_method = 'stripe' AND status = 'awaiting_payment';`,
    `CREATE TRIGGER trg_shop_release_stripe_stock AFTER UPDATE OF status ON shop_orders
WHEN OLD.payment_method = 'stripe' AND OLD.status = 'awaiting_payment' AND NEW.status = 'cancelled'
BEGIN
    UPDATE shop_stock SET quantity = quantity + 1 WHERE variant = OLD.variant;
END;`,
];
