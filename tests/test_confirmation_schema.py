"""Exercise the production schema and migrations against real SQLite."""
import concurrent.futures
import re
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NOW = 1_800_000_000_000


def connect(path=":memory:"):
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def fresh(db):
    db.executescript((ROOT / "schema.sql").read_text())
    db.commit()


def legacy_confirmation_schema(db):
    for migration in ("0001_waitlist.sql", "0002_waitlist_confirmations.sql"):
        db.executescript((ROOT / "migrations" / migration).read_text())


def insert_signup(db, email="one@example.test"):
    # RETURNING is deliberately the only new/duplicate decision. AFTER INSERT
    # triggers have run before the following indexed record/counter query.
    inserted = db.execute("""
        INSERT INTO waitlist_signups (email, vip_number)
        VALUES (?, (SELECT rows_added + 1 FROM waitlist_stats WHERE id = 1))
        ON CONFLICT(email) DO NOTHING RETURNING id
    """, (email,)).fetchone()
    signup = db.execute("""
        SELECT s.id, s.vip_number, s.confirm_sent,
               stats.rows_added - stats.rows_deleted AS total
        FROM waitlist_signups AS s CROSS JOIN waitlist_stats AS stats
        WHERE s.email = ? AND stats.id = 1
    """, (email,)).fetchone()
    return inserted is not None, signup


def claim(db, job_id, token, now=NOW):
    return db.execute("""
        UPDATE waitlist_confirmation_outbox
        SET status = 'sending', attempts = attempts + 1,
            claim_token = ?, claimed_at = ?, error_code = NULL
        WHERE id = ? AND status = 'pending' AND next_attempt_at <= ? AND attempts < 5
        RETURNING id, signup_id, attempts, claim_token
    """, (token, now, job_id, now)).fetchone()


def finalize(db, job_id, token, provider_id="provider-123"):
    return db.execute("""
        UPDATE waitlist_confirmation_outbox
        SET status = 'sent', provider_message_id = ?, error_code = NULL
        WHERE id = ? AND claim_token = ? AND status IN ('sending', 'uncertain')
        RETURNING id
    """, (provider_id, job_id, token)).fetchone()


class ConfirmationSchemaTests(unittest.TestCase):
    def setUp(self):
        self.db = connect()
        legacy_confirmation_schema(self.db)

    def tearDown(self):
        self.db.close()

    def add(self, email="one@example.test"):
        is_new, signup = insert_signup(self.db, email)
        self.assertTrue(is_new)
        job = self.db.execute(
            "SELECT * FROM waitlist_confirmation_outbox WHERE signup_id = ?",
            (signup["id"],),
        ).fetchone()
        self.assertIsNotNone(job)
        return signup, job

    def test_legacy_migration_seeds_counters_without_emails(self):
        db = connect()
        self.addCleanup(db.close)
        db.executescript((ROOT / "migrations/0001_waitlist.sql").read_text())
        db.execute("INSERT INTO waitlist_signups (email, vip_number) VALUES ('old@example.test', 40)")
        db.execute("INSERT INTO waitlist_signups (email, vip_number) VALUES ('older@example.test', 15)")
        db.commit()
        db.executescript((ROOT / "migrations/0002_waitlist_confirmations.sql").read_text())
        self.assertEqual(db.execute("SELECT COUNT(*) FROM waitlist_confirmation_outbox").fetchone()[0], 0)
        self.assertEqual(db.execute("SELECT SUM(confirm_sent) FROM waitlist_signups").fetchone()[0], 0)
        self.assertEqual(tuple(db.execute("SELECT rows_added, rows_deleted FROM waitlist_stats").fetchone()), (40, 38))
        is_new, row = insert_signup(db, "new@example.test")
        self.assertTrue(is_new)
        self.assertEqual((row["vip_number"], row["total"]), (41, 3))
        self.assertEqual(db.execute("SELECT COUNT(*) FROM waitlist_confirmation_outbox").fetchone()[0], 1)

    def test_migration_preserves_existing_monotonic_counters(self):
        db = connect()
        self.addCleanup(db.close)
        db.executescript((ROOT / "migrations/0001_waitlist.sql").read_text())
        db.execute("INSERT INTO waitlist_signups (email, vip_number) VALUES ('old@example.test', 80)")
        db.executescript("""
            CREATE TABLE waitlist_stats (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                rows_added INTEGER NOT NULL DEFAULT 0 CHECK (rows_added >= 0),
                rows_deleted INTEGER NOT NULL DEFAULT 0 CHECK (rows_deleted >= 0),
                CHECK (rows_deleted <= rows_added)
            );
            INSERT INTO waitlist_stats VALUES (1, 100, 99);
        """)
        db.executescript((ROOT / "migrations/0002_waitlist_confirmations.sql").read_text())
        self.assertEqual(tuple(db.execute("SELECT rows_added, rows_deleted FROM waitlist_stats").fetchone()), (100, 99))
        _, row = insert_signup(db, "new@example.test")
        self.assertEqual((row["vip_number"], row["total"]), (101, 2))

    def test_duplicate_signup_creates_one_job_and_reuses_vip(self):
        first, signup = insert_signup(self.db, "one@example.test")
        second, duplicate = insert_signup(self.db, "ONE@example.test")
        self.assertTrue(first)
        self.assertFalse(second)
        self.assertEqual(dict(signup), dict(duplicate))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM waitlist_confirmation_outbox").fetchone()[0], 1)
        self.assertEqual(tuple(self.db.execute("SELECT rows_added, rows_deleted FROM waitlist_stats").fetchone()), (1, 0))

    def test_unique_job_reference_and_foreign_key_cascade(self):
        signup, job = self.add()
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO waitlist_confirmation_outbox (signup_id) VALUES (?)", (signup["id"],))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO waitlist_confirmation_outbox (signup_id) VALUES (999999)")
        self.db.execute("DELETE FROM waitlist_signups WHERE id = ?", (signup["id"],))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM waitlist_confirmation_outbox").fetchone()[0], 0)
        self.assertEqual(tuple(self.db.execute("SELECT rows_added, rows_deleted FROM waitlist_stats").fetchone()), (1, 1))
        _, next_signup = insert_signup(self.db, "next@example.test")
        self.assertEqual(next_signup["vip_number"], 2)

    def test_outbox_constraints_and_immutable_reference(self):
        signup, job = self.add()
        self.add("two@example.test")
        for assignment in (
            "status = 'invalid'", "attempts = -1", "attempts = 6", "attempts = 1.5",
            "next_attempt_at = -1", "next_attempt_at = 1.5", "claim_token = ''",
            "claimed_at = -1", "provider_message_id = '   '", "error_code = 'email@example.test'",
            "error_code = '" + "x" * 65 + "'", "status = 'sending'", "status = 'sent'",
        ):
            with self.subTest(assignment=assignment), self.assertRaises(sqlite3.IntegrityError):
                self.db.execute(f"UPDATE waitlist_confirmation_outbox SET {assignment} WHERE id = ?", (job["id"],))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE waitlist_confirmation_outbox SET signup_id = 2 WHERE id = ?", (job["id"],))
        self.assertEqual(self.db.execute("SELECT signup_id FROM waitlist_confirmation_outbox WHERE id = ?", (job["id"],)).fetchone()[0], signup["id"])

    def test_flag_is_derived_and_guards_direct_writes(self):
        signup, job = self.add()
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE waitlist_signups SET confirm_sent = 1 WHERE id = ?", (signup["id"],))
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO waitlist_signups (email, confirm_sent) VALUES ('manual@example.test', 1)")
        claim(self.db, job["id"], "claim-one")
        self.assertIsNone(finalize(self.db, job["id"], "wrong-claim"))
        self.assertIsNotNone(finalize(self.db, job["id"], "claim-one"))
        self.assertEqual(self.db.execute("SELECT confirm_sent FROM waitlist_signups WHERE id = ?", (signup["id"],)).fetchone()[0], 1)
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE waitlist_signups SET confirm_sent = 0 WHERE id = ?", (signup["id"],))
        self.db.execute("DELETE FROM waitlist_confirmation_outbox WHERE id = ?", (job["id"],))
        self.assertEqual(self.db.execute("SELECT confirm_sent FROM waitlist_signups WHERE id = ?", (signup["id"],)).fetchone()[0], 0)

    def test_signup_and_success_finalization_roll_back_atomically(self):
        self.db.execute("BEGIN")
        self.add()
        self.db.rollback()
        for table in ("waitlist_signups", "waitlist_confirmation_outbox"):
            self.assertEqual(self.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)
        self.assertEqual(self.db.execute("SELECT rows_added FROM waitlist_stats").fetchone()[0], 0)
        signup, job = self.add()
        claim(self.db, job["id"], "claim-one")
        self.db.commit()
        self.db.execute("BEGIN")
        finalize(self.db, job["id"], "claim-one")
        self.db.rollback()
        self.assertEqual(self.db.execute("SELECT status FROM waitlist_confirmation_outbox WHERE id = ?", (job["id"],)).fetchone()[0], "sending")
        self.assertEqual(self.db.execute("SELECT confirm_sent FROM waitlist_signups WHERE id = ?", (signup["id"],)).fetchone()[0], 0)
        self.assertIsNone(claim(self.db, job["id"], "another-claim"))

    def test_flag_failure_rolls_back_success_transition(self):
        _, job = self.add()
        claim(self.db, job["id"], "claim-one")
        self.db.execute("""
            CREATE TRIGGER simulated_flag_failure BEFORE UPDATE OF confirm_sent ON waitlist_signups
            WHEN NEW.confirm_sent = 1 BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END
        """)
        with self.assertRaises(sqlite3.IntegrityError):
            finalize(self.db, job["id"], "claim-one")
        state = self.db.execute("SELECT status, provider_message_id FROM waitlist_confirmation_outbox WHERE id = ?", (job["id"],)).fetchone()
        self.assertEqual(tuple(state), ("sending", None))

    def test_stale_acceptance_is_uncertain_and_late_same_claim_can_finalize(self):
        signup, job = self.add()
        claim(self.db, job["id"], "claim-one", now=NOW - 600_001)
        self.db.execute("""
            UPDATE waitlist_confirmation_outbox SET status = 'uncertain', error_code = 'STALE_CLAIM'
            WHERE status = 'sending' AND claimed_at <= ?
        """, (NOW - 600_000,))
        self.assertIsNone(claim(self.db, job["id"], "new-claim"))
        self.assertIsNone(finalize(self.db, job["id"], "new-claim"))
        self.assertIsNotNone(finalize(self.db, job["id"], "claim-one"))
        self.assertEqual(self.db.execute("SELECT confirm_sent FROM waitlist_signups WHERE id = ?", (signup["id"],)).fetchone()[0], 1)

    def test_retries_keep_the_same_job_and_stop_at_five_attempts(self):
        _, job = self.add()
        for attempt in range(1, 6):
            row = claim(self.db, job["id"], f"claim-{attempt}", NOW + attempt * 60_000)
            self.assertEqual(row["attempts"], attempt)
            self.db.execute("""
                UPDATE waitlist_confirmation_outbox
                SET status = ?, next_attempt_at = ?, error_code = 'RATE_LIMITED'
                WHERE id = ? AND claim_token = ?
            """, ("failed" if attempt == 5 else "pending", NOW + (attempt + 1) * 60_000, job["id"], f"claim-{attempt}"))
        self.assertIsNone(claim(self.db, job["id"], "sixth", NOW + 10_000_000))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM waitlist_confirmation_outbox").fetchone()[0], 1)
        self.assertEqual(tuple(self.db.execute("SELECT status, attempts FROM waitlist_confirmation_outbox").fetchone()), ("failed", 5))

    def test_terminal_states_and_future_retries_cannot_be_claimed(self):
        for status in ("sent", "uncertain", "failed"):
            _, job = self.add(f"{status}@example.test")
            claim(self.db, job["id"], status)
            self.db.execute("""
                UPDATE waitlist_confirmation_outbox SET status = ?, provider_message_id = ? WHERE id = ?
            """, (status, "message" if status == "sent" else None, job["id"]))
            self.assertIsNone(claim(self.db, job["id"], "other"))
        _, future = self.add("future@example.test")
        self.db.execute("UPDATE waitlist_confirmation_outbox SET next_attempt_at = ? WHERE id = ?", (NOW + 1, future["id"]))
        self.assertIsNone(claim(self.db, future["id"], "future"))

    def test_query_plans_use_email_due_and_stale_indexes(self):
        plans = {
            "email": ("SELECT id FROM waitlist_signups WHERE email = ?", ("one@example.test",)),
            "due": ("SELECT id FROM waitlist_confirmation_outbox WHERE status = 'pending' AND attempts < 5 AND next_attempt_at <= ? ORDER BY next_attempt_at, id LIMIT 10", (NOW,)),
            "stale": ("SELECT id FROM waitlist_confirmation_outbox WHERE status = 'sending' AND claimed_at <= ?", (NOW - 600_000,)),
        }
        for name, (query, values) in plans.items():
            detail = " ".join(row[3] for row in self.db.execute("EXPLAIN QUERY PLAN " + query, values))
            with self.subTest(query=name):
                self.assertIn("INDEX", detail)
                self.assertNotIn("SCAN waitlist_signups", detail)
                if name != "email":
                    self.assertIn(f"idx_confirmation_{name}", detail)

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
                          "0019_billing_address", "0020_revert_billing_address", "0021_slovak_shipping", "0022_packeta_cod"):
            db.executescript((ROOT / f"migrations/{migration}.sql").read_text())
        self.assertEqual([tuple(r) for r in db.execute("SELECT country, payment_method, stripe_session_id FROM shop_orders ORDER BY id")],
                         [("CZ", "bank_transfer", None), ("CZ", "stripe", "cs_example"),
                          ("CZ", "bank_transfer", None), ("CZ", "bank_transfer", None)])
        self.assertEqual(db.execute("SELECT pdf FROM shop_invoice_files WHERE order_id = 1 AND kind = 'invoice'").fetchone()[0],
                         b"%PDF-original")
        self.assertEqual(tuple(db.execute("""SELECT status, attempts, claim_token, claimed_at
            FROM shop_customer_notifications WHERE order_id = 3 AND step = 'shipped'""").fetchone()),
                         ("sending", 2, "active", 123))
        self.assertEqual(dict(db.execute("SELECT step, status FROM shop_customer_notifications WHERE order_id = 1")),
                         {"claimed_payment": "sent", "paid": "pending", "shipped": "pending", "credit_note": "uncertain"})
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
        job = claim(db, 1, "claim-for-migration")
        finalize(db, job["id"], "claim-for-migration")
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

    def test_simultaneous_registrations_and_processors(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory) / "waitlist.sqlite")
            db = connect(path)
            legacy_confirmation_schema(db)
            db.close()
            barrier = threading.Barrier(2)

            def register(_):
                conn = connect(path)
                try:
                    barrier.wait()
                    conn.execute("BEGIN IMMEDIATE")
                    is_new, row = insert_signup(conn, "race@example.test")
                    result = is_new, row["id"], row["vip_number"], row["total"]
                    conn.commit()
                    return result
                finally:
                    conn.close()

            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(register, range(2)))
            self.assertEqual(sorted(row[0] for row in results), [False, True])
            self.assertEqual({row[1:] for row in results}, {(1, 1, 1)})
            barrier = threading.Barrier(2)
            provider_calls = []
            lock = threading.Lock()

            def process(number):
                conn = connect(path)
                try:
                    barrier.wait()
                    row = claim(conn, 1, f"processor-{number}")
                    conn.commit()
                    if row is not None:
                        with lock:
                            provider_calls.append(number)
                        finalize(conn, 1, f"processor-{number}")
                        conn.commit()
                    return row is not None
                finally:
                    conn.close()

            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                claimed = list(pool.map(process, range(2)))
            self.assertEqual(sorted(claimed), [False, True])
            self.assertEqual(len(provider_calls), 1)
            db = connect(path)
            self.addCleanup(db.close)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM waitlist_signups").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM waitlist_confirmation_outbox").fetchone()[0], 1)
            self.assertEqual(tuple(db.execute("SELECT status, attempts FROM waitlist_confirmation_outbox").fetchone()), ("sent", 1))
            self.assertEqual(db.execute("SELECT confirm_sent FROM waitlist_signups").fetchone()[0], 1)


if __name__ == "__main__":
    unittest.main()
