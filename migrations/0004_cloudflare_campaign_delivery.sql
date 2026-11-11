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

UPDATE email_campaigns SET
    html = replace(html, '{{{RESEND_UNSUBSCRIBE_URL}}}', '{{UNSUBSCRIBE_URL}}'),
    text = replace(text, '{{{RESEND_UNSUBSCRIBE_URL}}}', '{{UNSUBSCRIBE_URL}}')
WHERE status IN ('preparing', 'ready');
