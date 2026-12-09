-- Leave historical signup fields and all campaign data intact.
DROP TRIGGER IF EXISTS trg_waitlist_signups_insert_stats;
DROP TRIGGER IF EXISTS trg_waitlist_signups_delete_stats;
DROP TRIGGER IF EXISTS trg_waitlist_signups_confirmation;
DROP TRIGGER IF EXISTS trg_waitlist_confirm_sent_insert_guard;
DROP TRIGGER IF EXISTS trg_waitlist_confirm_sent_update_guard;
DROP TRIGGER IF EXISTS trg_confirmation_signup_reference_guard;
DROP TRIGGER IF EXISTS trg_confirmation_insert_flag;
DROP TRIGGER IF EXISTS trg_confirmation_update_flag;
DROP TRIGGER IF EXISTS trg_confirmation_delete_flag;

DROP TABLE IF EXISTS waitlist_confirmation_outbox;
DROP TABLE IF EXISTS waitlist_stats;
