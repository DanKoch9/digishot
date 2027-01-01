"""Exercise the production schema and migrations against real SQLite."""
import re
import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def connect():
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def fresh(db):
    db.executescript((ROOT / "schema.sql").read_text())
    db.commit()


class SchemaTests(unittest.TestCase):
    def test_shop_migrations_preserve_order_references_and_notification_history(self):
        db = connect()
        self.addCleanup(db.close)
        db.executescript((ROOT / "migrations/0005_shop.sql").read_text())
        for number, status in enumerate(("awaiting_payment", "paid", "shipped", "cancelled"), 1):
            db.execute("""INSERT INTO shop_orders (request_id, receipt_hash, variant, name, email, phone, street, city,
                postal_code, country, price_cents, shipping_cents, iban, recipient, message_template, vs_prefix,
                constant_symbol, specific_symbol, due_date, status, environment)
                VALUES (?, 'hash', 'black', 'Test', 'test@example.com', '777123456', 'Test 1', 'Praha', '11000',
                'CZ', 149000, 0, 'CZ5855000000001265098001', 'DigiShot', 'DIGISHOT {vs}', '', '', '',
                '2026-12-01', ?, 'preview')""", (str(number), status))
        db.executescript((ROOT / "migrations/0006_shop_customer_emails.sql").read_text())
        self.assertEqual([tuple(r) for r in db.execute("SELECT order_id, step, status FROM shop_customer_notifications ORDER BY id")],
                         [(1, "awaiting_payment", "pending"), (2, "paid", "pending"), (3, "shipped", "pending")])
        self.assertEqual(db.execute("SELECT COUNT(*) FROM shop_order_notifications").fetchone()[0], 4)
        self.assertEqual(db.execute("SELECT COUNT(*) FROM shop_orders WHERE language = 'cz'").fetchone()[0], 4)
        db.execute("UPDATE shop_orders SET variable_symbol = '2612345678' WHERE id = 1")
        db.execute("UPDATE shop_customer_notifications SET status = 'sent', provider_message_id = 'accepted' WHERE id = 1")
        db.execute("UPDATE sqlite_sequence SET seq = 8 WHERE name = 'shop_orders'")
        db.execute("UPDATE sqlite_sequence SET seq = 12 WHERE name = 'shop_customer_notifications'")
        db.executescript((ROOT / "migrations/0008_shop_claimed_payment.sql").read_text())
        db.executescript((ROOT / "migrations/0009_shop_stock.sql").read_text())
        db.executescript((ROOT / "migrations/0010_shop_stripe.sql").read_text())
        self.assertEqual(db.execute("""SELECT COUNT(*) FROM shop_orders
            WHERE payment_method = 'bank_transfer' AND stripe_session_id IS NULL""").fetchone()[0], 4)
        self.assertEqual(dict(db.execute("SELECT variant, quantity FROM shop_stock")),
                         dict.fromkeys(("blush", "white", "brown", "purple", "black"), 0))
        self.assertEqual([tuple(r) for r in db.execute("SELECT status, variable_symbol FROM shop_orders ORDER BY id")],
                         [("claimed_payment", "2612345678"), ("paid", "0000002"),
                          ("shipped", "0000003"), ("cancelled", "0000004")])
        self.assertEqual(tuple(db.execute("SELECT step, status, provider_message_id FROM shop_customer_notifications WHERE id = 1").fetchone()),
                         ("claimed_payment", "sent", "accepted"))
        self.assertEqual(db.execute("SELECT COUNT(*) FROM shop_order_notifications").fetchone()[0], 4)
        self.assertEqual(dict(db.execute("SELECT name, seq FROM sqlite_sequence")), {"shop_orders": 8, "shop_customer_notifications": 12})
        db.execute("UPDATE shop_orders SET payment_method = 'stripe', stripe_session_id = 'cs_example' WHERE id = 2")
        for migration in ("0011_stripe_order_lifecycle", "0013_packeta_pickup_point", "0014_shop_invoices"):
            db.executescript((ROOT / f"migrations/{migration}.sql").read_text())
        db.execute("UPDATE shop_orders SET status = 'paid' WHERE id = 1")
        db.execute("UPDATE shop_orders SET status = 'shipped' WHERE id = 1")
        db.execute("UPDATE shop_orders SET stripe_refund_status = 'succeeded' WHERE id = 1")
        db.execute("UPDATE shop_orders SET credit_note_email_status = 'sending' WHERE id = 1")
        db.executescript((ROOT / "migrations/0015_shop_documents.sql").read_text())
        db.execute("INSERT INTO shop_invoice_files (order_id, kind, pdf) VALUES (1, 'invoice', ?)", (b"%PDF-original",))
        db.execute("""UPDATE shop_customer_notifications SET status = 'sending', attempts = 2,
            claim_token = 'active', claimed_at = 123 WHERE order_id = 3 AND step = 'shipped'""")
        for migration in ("0016_packeta_export", "0017_stock_history", "0018_invoice_emails",
                          "0019_billing_address", "0020_revert_billing_address", "0021_slovak_shipping", "0022_packeta_cod",
                          "0023_export_final_stage"):
            db.executescript((ROOT / f"migrations/{migration}.sql").read_text())
        self.assertEqual([tuple(r) for r in db.execute("SELECT country, payment_method, stripe_session_id FROM shop_orders ORDER BY id")],
                         [("CZ", "bank_transfer", None), ("CZ", "stripe", "cs_example"),
                          ("CZ", "bank_transfer", None), ("CZ", "bank_transfer", None)])
        self.assertEqual(db.execute("SELECT pdf FROM shop_invoice_files WHERE order_id = 1 AND kind = 'invoice'").fetchone()[0],
                         b"%PDF-original")
        self.assertEqual(tuple(db.execute("""SELECT status, attempts, claim_token, claimed_at
            FROM shop_retired_notifications WHERE order_id = 3 AND step = 'shipped'""").fetchone()),
                         ("sending", 2, "active", 123))
        self.assertEqual(dict(db.execute("SELECT step, status FROM shop_customer_notifications WHERE order_id = 1")),
                         {"claimed_payment": "sent", "paid": "pending", "credit_note": "uncertain"})
        self.assertEqual([tuple(r) for r in db.execute("SELECT id, status FROM shop_orders WHERE packeta_exported_at IS NOT NULL ORDER BY id")],
                         [(1, "paid"), (3, "paid")])
        with self.assertRaises(sqlite3.IntegrityError):
            db.execute("UPDATE shop_orders SET status = 'shipped' WHERE id = 1")
        self.assertEqual(db.execute("SELECT provider_message_id FROM shop_customer_notifications WHERE id = 1").fetchone()[0], "accepted")
        self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_prague_business_date_at_midnight_and_dst_changes(self):
        db = connect()
        self.addCleanup(db.close)
        fresh(db)
        view = db.execute("SELECT sql FROM sqlite_master WHERE name = 'shop_business_date'").fetchone()[0]
        query = view.split(" AS\n", 1)[1].replace("'now'", ":utc")
        for utc, day in (("2026-12-31 23:00", "2027-01-01"), ("2026-03-28 22:30", "2026-03-28"),
                         ("2026-03-29 22:30", "2026-03-30"), ("2026-10-24 22:30", "2026-10-25"),
                         ("2026-10-25 22:30", "2026-10-25")):
            self.assertEqual(db.execute(query, {"utc": utc}).fetchone()[0], day)

    def test_retirement_preserves_subscribers_campaigns_and_unsubscribe_tokens(self):
        db = connect()
        self.addCleanup(db.close)
        retirement = ROOT / "migrations/0012_retire_waitlist_confirmations.sql"
        for migration in sorted(retirement.parent.glob("*.sql")):
            if migration == retirement:
                break
            db.executescript(migration.read_text())

        db.executemany("INSERT INTO waitlist_signups (email, vip_number) VALUES (?, ?)",
                       [(f"person{n}@example.test", n) for n in range(1, 149)])
        db.execute("""UPDATE waitlist_confirmation_outbox
                      SET status = 'sent', attempts = 1, claim_token = 'claim-for-migration',
                          claimed_at = 1800000000000, provider_message_id = 'provider-123'
                      WHERE signup_id = 1""")
        self.assertEqual(db.execute("SELECT confirm_sent FROM waitlist_signups WHERE id = 1").fetchone()[0], 1)
        db.execute("""INSERT INTO email_campaigns (id, subject, html, text, status)
                   VALUES ('past', 'Past campaign', 'body', 'body', 'submitted')""")
        db.execute("""INSERT INTO email_campaign_recipients (campaign_id, signup_id, email)
                   VALUES ('past', 1, 'person1@example.test')""")
        db.execute("""INSERT INTO email_campaign_deliveries (campaign_id, signup_id, status, unsubscribe_token)
                   VALUES ('past', 1, 'sent', 'old-link-token')""")
        db.execute("INSERT INTO email_campaign_unsubscribes (email) VALUES ('person2@example.test')")

        preserved = ("waitlist_signups", "email_campaigns", "email_campaign_recipients",
                     "email_campaign_deliveries", "email_campaign_unsubscribes")
        before = {table: db.execute(f"SELECT * FROM {table} ORDER BY 1").fetchall() for table in preserved}
        db.executescript(retirement.read_text())
        self.assertEqual(len(before["waitlist_signups"]), 148)
        for table, rows in before.items():
            self.assertEqual(db.execute(f"SELECT * FROM {table} ORDER BY 1").fetchall(), rows)
        self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_stock_history_starts_with_existing_balances(self):
        db = connect()
        self.addCleanup(db.close)
        for migration in sorted((ROOT / "migrations").glob("*.sql")):
            if migration.name == "0017_stock_history.sql":
                db.execute("UPDATE shop_stock SET quantity = 13, version = 2 WHERE variant = 'black'")
            db.executescript(migration.read_text())
        self.assertEqual(db.execute("SELECT COUNT(*) FROM shop_stock_history WHERE reason = 'opening'").fetchone()[0], 5)
        self.assertEqual(tuple(db.execute("""SELECT quantity_before, quantity_after, quantity, version
            FROM shop_stock_history JOIN shop_stock USING (variant) WHERE variant = 'black'""").fetchone()), (None, 13, 13, 2))

    def test_bootstrap_fresh_schema_and_migrations_are_equivalent(self):
        fresh_db = connect()
        self.addCleanup(fresh_db.close)
        fresh(fresh_db)
        bootstrap = connect()
        migrated = connect()
        self.addCleanup(bootstrap.close)
        self.addCleanup(migrated.close)
        text = (ROOT / "src/server/lib/schema.ts").read_text()
        statements = re.findall(r"`([^`]*)`", text)
        self.assertGreater(len(statements), 10)
        self.assertNotIn("ALTER TABLE", " ".join(statements))
        for statement in statements:
            bootstrap.execute(statement)
        for migration in sorted((ROOT / "migrations").glob("*.sql")):
            migrated.executescript(migration.read_text())
        for other in (bootstrap, migrated):
            for table in ("waitlist_signups", "email_campaigns", "email_campaign_recipients", "email_campaign_deliveries", "email_campaign_unsubscribes", "shop_settings", "shop_orders", "shop_order_notifications", "shop_customer_notifications", "shop_stock", "shop_stock_history", "shop_invoice_sequences", "shop_invoice_files"):
                self.assertEqual([tuple(r) for r in fresh_db.execute(f"PRAGMA table_info({table})")], [tuple(r) for r in other.execute(f"PRAGMA table_info({table})")])
                self.assertEqual([tuple(r) for r in fresh_db.execute(f"PRAGMA foreign_key_list({table})")], [tuple(r) for r in other.execute(f"PRAGMA foreign_key_list({table})")])
            # Migration 0001 already created a nonunique VIP index. Preserve it
            # for legacy data; fresh databases retain the existing unique index.
            actual = [(r[0], " ".join(r[1].split())) for r in other.execute("SELECT name, sql FROM sqlite_master WHERE type IN ('trigger', 'index') AND sql IS NOT NULL AND name != 'idx_waitlist_signups_vip_number' ORDER BY name")]
            expected = [(r[0], " ".join(r[1].split())) for r in fresh_db.execute("SELECT name, sql FROM sqlite_master WHERE type IN ('trigger', 'index') AND sql IS NOT NULL AND name != 'idx_waitlist_signups_vip_number' ORDER BY name")]
            self.assertEqual(actual, expected)
        for db in (fresh_db, bootstrap, migrated):
            self.assertEqual(db.execute("""
                SELECT name FROM sqlite_master
                WHERE name IN ('waitlist_stats', 'waitlist_confirmation_outbox')
                   OR (type = 'trigger' AND tbl_name = 'waitlist_signups')
            """).fetchall(), [])


if __name__ == "__main__":
    unittest.main()
