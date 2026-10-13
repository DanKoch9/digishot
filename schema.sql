-- =============================================================================
-- DigiShot Waitlist Database Schema
-- Database: Cloudflare D1 (SQLite)
-- Table: waitlist_signups
-- =============================================================================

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
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Unique index enforcing case-insensitive unique email registrations
CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_signups_email 
ON waitlist_signups(email COLLATE NOCASE);

-- Index for chronological queries, analytics, and admin dashboard exports
CREATE INDEX IF NOT EXISTS idx_waitlist_signups_created_at 
ON waitlist_signups(created_at DESC);

-- Index for honest sequential numbering and queue verification
CREATE INDEX IF NOT EXISTS idx_waitlist_signups_vip_number 
ON waitlist_signups(vip_number DESC);

-- Composite index for camera variant and marketing source analytics
CREATE INDEX IF NOT EXISTS idx_waitlist_signups_source_variant 
ON waitlist_signups(source, variant);
