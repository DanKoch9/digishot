-- Automatic confirmations: migrate before deploying the updated Worker.
-- Installing the INSERT trigger intentionally leaves legacy signups without jobs.
-- D1 enforces foreign keys; enable them in direct SQLite validation as well.
PRAGMA foreign_keys = ON;

ALTER TABLE waitlist_signups
ADD COLUMN confirm_sent INTEGER NOT NULL DEFAULT 0 CHECK (confirm_sent IN (0, 1));

CREATE TABLE IF NOT EXISTS waitlist_stats (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    rows_added INTEGER NOT NULL DEFAULT 0 CHECK (rows_added >= 0),
    rows_deleted INTEGER NOT NULL DEFAULT 0 CHECK (rows_deleted >= 0),
    CHECK (rows_deleted <= rows_added)
);

-- Baseline legacy databases without counters. A previously issued VIP number
-- remains reserved, even if earlier signups were deleted.
INSERT INTO waitlist_stats (id, rows_added, rows_deleted)
SELECT 1,
       MAX(COUNT(*), COALESCE(MAX(vip_number), 0)),
       MAX(COUNT(*), COALESCE(MAX(vip_number), 0)) - COUNT(*)
FROM waitlist_signups
WHERE 1
ON CONFLICT(id) DO NOTHING;

-- Preserve both cumulative counters while repairing an incomplete old baseline.
UPDATE waitlist_stats
SET rows_added = MAX(rows_added,
                     rows_deleted + (SELECT COUNT(*) FROM waitlist_signups),
                     COALESCE((SELECT MAX(vip_number) FROM waitlist_signups), 0)),
    rows_deleted = MAX(rows_added,
                       rows_deleted + (SELECT COUNT(*) FROM waitlist_signups),
                       COALESCE((SELECT MAX(vip_number) FROM waitlist_signups), 0))
                   - (SELECT COUNT(*) FROM waitlist_signups)
WHERE id = 1;

CREATE TRIGGER IF NOT EXISTS trg_waitlist_signups_insert_stats
AFTER INSERT ON waitlist_signups
BEGIN
    UPDATE waitlist_stats SET rows_added = rows_added + 1 WHERE id = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_waitlist_signups_delete_stats
AFTER DELETE ON waitlist_signups
BEGIN
    UPDATE waitlist_stats SET rows_deleted = rows_deleted + 1 WHERE id = 1;
END;

CREATE TABLE IF NOT EXISTS waitlist_confirmation_outbox (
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
);

CREATE INDEX IF NOT EXISTS idx_confirmation_due
ON waitlist_confirmation_outbox(next_attempt_at, id)
WHERE status = 'pending' AND attempts < 5;

CREATE INDEX IF NOT EXISTS idx_confirmation_stale
ON waitlist_confirmation_outbox(claimed_at, id)
WHERE status = 'sending';

-- Only signups inserted after this trigger is installed receive a job.
CREATE TRIGGER IF NOT EXISTS trg_waitlist_signups_confirmation
AFTER INSERT ON waitlist_signups
BEGIN
    INSERT INTO waitlist_confirmation_outbox (signup_id) VALUES (NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_waitlist_confirm_sent_insert_guard
BEFORE INSERT ON waitlist_signups
WHEN NEW.confirm_sent != 0
BEGIN
    SELECT RAISE(ABORT, 'confirm_sent must agree with the confirmation outbox');
END;

CREATE TRIGGER IF NOT EXISTS trg_waitlist_confirm_sent_update_guard
BEFORE UPDATE OF confirm_sent ON waitlist_signups
WHEN NEW.confirm_sent != CASE WHEN EXISTS (
    SELECT 1 FROM waitlist_confirmation_outbox
    WHERE signup_id = NEW.id AND status = 'sent'
) THEN 1 ELSE 0 END
BEGIN
    SELECT RAISE(ABORT, 'confirm_sent must agree with the confirmation outbox');
END;

CREATE TRIGGER IF NOT EXISTS trg_confirmation_signup_reference_guard
BEFORE UPDATE OF signup_id ON waitlist_confirmation_outbox
WHEN NEW.signup_id != OLD.signup_id
BEGIN
    SELECT RAISE(ABORT, 'confirmation signup reference is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_confirmation_insert_flag
AFTER INSERT ON waitlist_confirmation_outbox
BEGIN
    UPDATE waitlist_signups
    SET confirm_sent = CASE WHEN NEW.status = 'sent' THEN 1 ELSE 0 END
    WHERE id = NEW.signup_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_confirmation_update_flag
AFTER UPDATE OF status ON waitlist_confirmation_outbox
BEGIN
    UPDATE waitlist_signups
    SET confirm_sent = CASE WHEN NEW.status = 'sent' THEN 1 ELSE 0 END
    WHERE id = NEW.signup_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_confirmation_delete_flag
AFTER DELETE ON waitlist_confirmation_outbox
BEGIN
    UPDATE waitlist_signups SET confirm_sent = 0 WHERE id = OLD.signup_id;
END;
