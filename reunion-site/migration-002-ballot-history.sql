-- Keeps the earlier version of a ballot each time it is changed.
-- Only adds a table; nothing existing is altered. Run once against the live database:
--   npx wrangler d1 execute burkeruder-crew --remote --file=reunion-site/migration-002-ballot-history.sql
-- The API works with or without it, so it can run before or after a release.
--
-- To see how one ballot changed, newest first:
--   SELECT * FROM reunion_rsvp_history WHERE ballot_id = '...' ORDER BY history_id DESC;
CREATE TABLE IF NOT EXISTS reunion_rsvp_history (
  history_id INTEGER PRIMARY KEY AUTOINCREMENT,
  ballot_id TEXT NOT NULL,
  name_key TEXT NOT NULL,
  name TEXT NOT NULL,
  household TEXT,
  party_size INTEGER NOT NULL,
  picks TEXT NOT NULL,
  note TEXT,
  attendees TEXT,
  filed_at TEXT,
  replaced_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS reunion_rsvp_history_ballot ON reunion_rsvp_history (ballot_id);
