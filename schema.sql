-- The whole database, as it is live. Column order matches too, so a backup loads straight in.
-- tests: functions/_shared/schema.test.ts runs the API's queries against this file.
CREATE TABLE IF NOT EXISTS crew (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  site_url TEXT,
  photo_key TEXT,
  bio TEXT,
  approved INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  twitter TEXT,
  github TEXT,
  linkedin TEXT,
  discord TEXT,
  instagram TEXT,
  email TEXT,
  position INTEGER
);

CREATE TABLE IF NOT EXISTS subscribers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  confirmed INTEGER DEFAULT 0,
  confirm_token TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS log_entries (
  id TEXT PRIMARY KEY,
  day INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  published INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bottles (
  id TEXT PRIMARY KEY,
  message TEXT NOT NULL,
  author TEXT,
  approved INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS rate_limits (
  ip TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  window_start INTEGER NOT NULL,
  PRIMARY KEY (ip, endpoint)
);

CREATE TABLE IF NOT EXISTS action_tokens (
  token TEXT PRIMARY KEY,
  crew_id TEXT NOT NULL,
  action TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reunion_rsvps (
  id TEXT PRIMARY KEY,
  name_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  household TEXT,
  party_size INTEGER NOT NULL DEFAULT 1,
  picks TEXT NOT NULL,
  note TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  attendees TEXT
);

-- Hard spend caps: one row per service per day ("d:YYYY-MM-DD") and per month ("m:YYYY-MM").
CREATE TABLE IF NOT EXISTS spend_counters (
  service TEXT NOT NULL,
  period TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (service, period)
);
