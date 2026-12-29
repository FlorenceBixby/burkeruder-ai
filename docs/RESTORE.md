# Restoring the database and photos

Use the smallest tool that does the job. Anything that writes to the live database or live photos needs Burke's yes first.

The commands need a signed-in `npx wrangler` (`npx wrangler login`).

| Tool | Covers | Use it when |
|---|---|---|
| Time Travel | The whole database, to the minute | A recent bad change or delete |
| Nightly copy | The database as SQL (30 days) and every crew photo | Time Travel doesn't reach back far enough, or a photo is missing |
| Put a release back | The site's code, not its data | A release went wrong (see README.md, "Releases") |

## 1. Time Travel

```bash
npx wrangler d1 time-travel info burkeruder-crew
# Rewinds the LIVE database. It prints a bookmark that undoes the rewind: keep it.
npx wrangler d1 time-travel restore burkeruder-crew --timestamp=2027-01-10T14:00:00Z
```

## 2. The nightly copy

**Setting it up, once:**

1. Create the private bucket: `npx wrangler r2 bucket create burkeruder-ai-backups`. Leave its public access off.
2. Set the repository variable `BACKUPS` to `on`.
3. Start the first publish by hand: GitHub, Actions, "Backup Worker", "Run workflow", on `main`. Later changes to `workers/backup` publish themselves.
4. After the next 08:30 UTC, check `status.json` as below.

The Worker `burkeruder-ai-backup` (`workers/backup`) runs at 08:30 UTC and writes to the private bucket `burkeruder-ai-backups`:

- `database/YYYY-MM-DD.sql`: the whole database. Kept 30 days, and the newest 7 always stay. Each one was proven before it was put here: the Worker loads it into an empty database of its own, compares every table row for row, and empties that database again.
- `unchecked.sql`: there only when the last copy did not pass that check.
- `photos/crew/...`: each crew photo, copied once. When a photo leaves the site, its copy goes 30 days later.
- `status.json`: the last run, the last good run, and the newest proven copy with its rows per table. `"ok"` is `false` while a run is under way.
- `urgent.json`: there only while something is wrong. One line on what broke, one on what is needed.

**Is it healthy?** Yes when `"ok": true` and `lastSuccessAt` is under 26 hours old:

```bash
npx wrangler r2 object get burkeruder-ai-backups/status.json --remote --pipe
```

**Look at a copy without touching anything live:**

```bash
npx wrangler r2 object get burkeruder-ai-backups/database/2027-01-10.sql --remote --file restore.sql
npx wrangler d1 create burkeruder-restore-test
npx wrangler d1 execute burkeruder-restore-test --remote --file restore.sql
npx wrangler d1 execute burkeruder-restore-test --remote --command "SELECT COUNT(*) FROM crew"
```

Compare the counts with `status.json` or the third line of `restore.sql`. To bring back a few rows, copy their `INSERT` lines from the file into the live database. Text with line breaks is written as `CAST(X'...' AS TEXT)` and loads as normal text; a very long row also needs the `restore_parts` lines just above it. To replace the whole database, load the file into a new one and point `database_id` in `wrangler.toml` and `workers/backup/wrangler.toml` at it, then release.

**Bring a photo back:**

```bash
npx wrangler r2 object get burkeruder-ai-backups/photos/crew/NAME --remote --file photo
npx wrangler r2 object put burkeruder-crew-photos/crew/NAME --remote --file photo --content-type image/png
```

The files hold people's names and email addresses. Keep them out of git, and delete your copy and the test database when done.

## When it fails

1. Read `urgent.json` and `status.json`, then the Worker's log in the Cloudflare dashboard.
2. Fix the cause. A run that failed once usually works the next night.
3. If you need a copy before then, make one by hand: `npx wrangler d1 export burkeruder-crew --remote --output "$HOME/burkeruder-copy.sql"`.
4. `urgent.json` disappears by itself after a good run.

## Rehearsals

- **2026-12-29, on a local copy with test data:** the Worker ran, its SQL file loaded into an empty database, the row counts matched in every table compared, and a photo came back byte for byte.
- **Every CI run:** `tests/backup-d1.test.mjs` runs the real Worker on a local D1 with awkward test data, loads its copy with the command above, and compares every table.
