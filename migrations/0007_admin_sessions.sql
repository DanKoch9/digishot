-- Revocable admin sessions. Raw session tokens and passwords are never stored.
CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
    environment TEXT NOT NULL CHECK (environment IN ('production', 'preview', 'local')),
    origin TEXT NOT NULL,
    credential_hash TEXT NOT NULL CHECK (length(credential_hash) = 64),
    expires_at INTEGER NOT NULL CHECK (typeof(expires_at) = 'integer' AND expires_at > 0)
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expiry ON admin_sessions(expires_at);
