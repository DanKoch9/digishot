-- Migration: 0001_waitlist.sql
-- Description: Initial schema for DigiShot Drop Waitlist
-- Target: Cloudflare D1 (SQLite)

-- 1. Create the waitlist_signups table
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

-- 2. Create performance & constraint indexes
CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_signups_email 
ON waitlist_signups(email COLLATE NOCASE);

CREATE INDEX IF NOT EXISTS idx_waitlist_signups_created_at 
ON waitlist_signups(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_waitlist_signups_vip_number 
ON waitlist_signups(vip_number DESC);

CREATE INDEX IF NOT EXISTS idx_waitlist_signups_source_variant 
ON waitlist_signups(source, variant);
