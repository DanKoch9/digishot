-- Marketing campaigns are separate from transactional signup confirmations.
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
