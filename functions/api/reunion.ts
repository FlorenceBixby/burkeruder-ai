import { ADMIN_WAIT_MESSAGE, checkAdmin } from "../_shared/admin-gate.ts";
import { readJson, text } from "../_shared/input.ts";
import { checkRateLimit, requestIp, returnTry } from "../_shared/rate-limit.ts";
interface Env {
  DB: D1Database;
  REUNION_CODE?: string;
  ADMIN_TOKEN: string;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Reunion-Word",
};

// The family word lives ONLY in the REUNION_CODE secret. This repo is public, so a
// fallback constant here would publish the gate combination alongside the lock — the
// endpoint fails closed instead, with an error the page can explain to a human.
//   npx wrangler pages secret put REUNION_CODE --project-name burkeruder-ai

type Vote = "yes" | "maybe" | "no";
const VOTES: Vote[] = ["yes", "maybe", "no"];

function codeConfigured(env: Env): boolean {
  return !!env.REUNION_CODE && env.REUNION_CODE.trim().length > 0;
}

function codeOk(env: Env, supplied: string | null): boolean {
  if (!codeConfigured(env)) return false;
  const expected = env.REUNION_CODE!.trim().toLowerCase();
  const given = (supplied || "").trim().toLowerCase();
  return given.length > 0 && given === expected;
}

const NOT_CONFIGURED = {
  error: "The family word hasn't been set up yet — Burke needs to set the REUNION_CODE secret.",
  code: "not_configured",
};

// The page sends the word in this header, percent-encoded so any letter survives.
// The older ways (?code= when reading, "code" in the body when filing) still work.
const WORD_HEADER = "X-Reunion-Word";

function wordFromHeader(request: Request): string | null {
  const raw = request.headers.get(WORD_HEADER);
  if (raw === null) return null;
  try { return decodeURIComponent(raw); } catch { return raw; }
}

// Hourly numbers per connection. Loose on purpose: at a gathering the whole family can be
// on one connection. Only wrong words count toward the first; a right word gives its try
// back, so reading the board has no limit for anyone who knows the word.
const WRONG_WORDS_PER_HOUR = 100;
const BALLOTS_PER_HOUR = 200;

// The poll keeps working if the counter doesn't: a counting problem never blocks anyone.
async function takeTry(db: D1Database, ip: string, endpoint: string, limit: number): Promise<boolean> {
  try {
    return await checkRateLimit(db, ip, endpoint, limit);
  } catch {
    console.error("reunion: the hourly counter could not be used");
    return true;
  }
}

const WRONG_WORD = { error: "That word isn't on the guest list." };
const TOO_MANY_WORDS = { error: "Too many tries from this connection. Wait an hour, then try again." };

// Null when the word is right, otherwise the answer to send.
async function wordProblem(request: Request, env: Env, supplied: string | null): Promise<Response | null> {
  if (!codeConfigured(env)) return Response.json(NOT_CONFIGURED, { status: 503, headers: CORS });
  // No word at all isn't a try.
  if (!(supplied ?? "").trim()) return Response.json(WRONG_WORD, { status: 401, headers: CORS });
  const ip = requestIp(request);
  if (!(await takeTry(env.DB, ip, "reunion-word", WRONG_WORDS_PER_HOUR))) {
    return Response.json(TOO_MANY_WORDS, { status: 429, headers: CORS });
  }
  if (!codeOk(env, supplied)) return Response.json(WRONG_WORD, { status: 401, headers: CORS });
  await returnTry(env.DB, ip, "reunion-word").catch(() => {});
  return null;
}

// The attendees column arrived after the first ballots were filed. Probing for it keeps
// this function deployable in either order relative to the D1 migration, instead of
// hard-failing every request until someone remembers to run the ALTER TABLE.
// Only a positive result is cached. Caching "missing" would outlive the ALTER TABLE and
// keep silently discarding attendee names until the isolate happened to recycle.
let attendeesColumnCache = false;
async function attendeesColumnExists(db: D1Database): Promise<boolean> {
  if (attendeesColumnCache) return true;
  try {
    const { results } = await db.prepare("PRAGMA table_info(reunion_rsvps)").all<{ name: string }>();
    attendeesColumnCache = results.some((c) => c.name === "attendees");
  } catch {
    return false;
  }
  return attendeesColumnCache;
}

async function historyTableExists(db: D1Database): Promise<boolean> {
  try {
    return !!(await db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'reunion_rsvp_history'").first());
  } catch {
    return false;
  }
}

// Saves a ballot and, in the same transaction, keeps the version it replaces (if there is
// one and something changed). Without the history table, or if keeping history fails, the
// ballot is still saved.
async function saveBallot(
  db: D1Database,
  save: D1PreparedStatement,
  replaces: { column: "id" | "name_key"; value: string },
  next: { name: string; household: string | null; picks: string; note: string | null; attendees: string }
): Promise<void> {
  if (await historyTableExists(db)) {
    const keep = db.prepare(
      `INSERT INTO reunion_rsvp_history (ballot_id, name_key, name, household, party_size, picks, note, attendees, filed_at)
       SELECT id, name_key, name, household, party_size, picks, note, attendees, updated_at FROM reunion_rsvps
       WHERE ${replaces.column} = ? AND NOT (name IS ? AND household IS ? AND picks IS ? AND note IS ? AND attendees IS ?)`
    ).bind(replaces.value, next.name, next.household, next.picks, next.note, next.attendees);
    try {
      await db.batch([keep, save]);
      return;
    } catch {
      console.error("reunion: the earlier version could not be kept");
    }
  }
  await save.run();
}

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

  const url = new URL(request.url);

  if (request.method === "GET") {
    const admin = await checkAdmin(request, env);
    if (admin === "wait") return Response.json({ error: ADMIN_WAIT_MESSAGE }, { status: 429, headers: CORS });
    if (admin !== "ok") {
      const problem = await wordProblem(request, env, wordFromHeader(request) ?? url.searchParams.get("code"));
      if (problem) return problem;
    }

    const hasAttendees = await attendeesColumnExists(env.DB);
    const cols = `id, name, household, party_size, picks, note, created_at${hasAttendees ? ", attendees" : ""}`;
    const { results } = await env.DB.prepare(
      `SELECT ${cols} FROM reunion_rsvps ORDER BY created_at ASC`
    ).all<{ id: string; name: string; household: string | null; party_size: number; picks: string; note: string | null; created_at: string; attendees?: string | null }>();

    const ballots = results.map((r) => {
      let picks: Record<string, Vote> = {};
      try { picks = JSON.parse(r.picks) as Record<string, Vote>; } catch { picks = {}; }
      let attendees: string[] = [];
      try { attendees = JSON.parse(r.attendees || "[]") as string[]; } catch { attendees = []; }
      // Ballots filed before the roster switched from a party-size count to real names
      // still only know how many people were coming, so stand in the filer's name.
      if (!Array.isArray(attendees) || attendees.length === 0) attendees = [r.name];
      return { ...r, picks, attendees };
    });

    return Response.json({ ballots }, { headers: { ...CORS, "Cache-Control": "no-store" } });
  }

  if (request.method === "POST") {
    const body = await readJson(request);
    if (!body) return Response.json({ error: "Could not read that ballot." }, { status: 400, headers: CORS });

    const problem = await wordProblem(request, env, wordFromHeader(request) ?? text(body.code));
    if (problem) return problem;
    if (!(await takeTry(env.DB, requestIp(request), "reunion", BALLOTS_PER_HOUR))) {
      return Response.json({ error: "Too many ballots from this address. Try again in an hour." }, { status: 429, headers: CORS });
    }

    const name = text(body.name);
    if (!name) return Response.json({ error: "We need a name on the ballot." }, { status: 400, headers: CORS });
    if (name.length > 60) return Response.json({ error: "That name is too long for the box score." }, { status: 400, headers: CORS });

    const household = text(body.household).slice(0, 60) || null;
    const note = text(body.note).slice(0, 280) || null;

    // The ballot now names everyone coming rather than counting them. The filer is always
    // the first attendee, so party_size stays meaningful for anything reading the old column.
    const attendees = (Array.isArray(body.attendees) ? body.attendees : [])
      .map((a) => String(a ?? "").trim())
      .filter(Boolean)
      .map((a) => a.slice(0, 60))
      .filter((a, i, arr) => arr.findIndex((b) => b.toLowerCase() === a.toLowerCase()) === i)
      .slice(0, 30);
    if (attendees.length === 0 || attendees[0].toLowerCase() !== name.toLowerCase()) {
      attendees.unshift(name);
    }
    const partySize = attendees.length;

    // Keys must be plain ISO calendar dates, and there is a hard ceiling on how many a
    // single ballot can carry — the page only ever sends ~60, and without a cap one
    // request could park an unbounded JSON blob in the row.
    const MAX_PICKS = 400;
    const picks: Record<string, Vote> = {};
    for (const [k, v] of Object.entries(body.picks ?? {})) {
      if (Object.keys(picks).length >= MAX_PICKS) break;
      if (typeof k === "string" && /^\d{4}-\d{2}-\d{2}$/.test(k) && VOTES.includes(v as Vote)) {
        picks[k] = v as Vote;
      }
    }
    if (Object.keys(picks).length === 0) {
      return Response.json({ error: "Mark at least one day before you file." }, { status: 400, headers: CORS });
    }

    // Identity is normally name+household, but that alone means editing the household
    // field files a *second* ballot and double-counts the household. So a client that
    // already knows its ballot id amends that row directly, whatever it renames itself to.
    const nameKey = `${name.toLowerCase()}|${(household ?? "").toLowerCase()}`;
    const ballotId = typeof body.ballotId === "string" && /^[A-Za-z0-9-]{1,36}$/.test(body.ballotId)
      ? body.ballotId
      : null;

    const byKey = await env.DB.prepare(
      "SELECT id FROM reunion_rsvps WHERE name_key = ?"
    ).bind(nameKey).first<{ id: string }>();

    let targetId: string | null = null;
    if (ballotId) {
      const own = await env.DB.prepare(
        "SELECT id FROM reunion_rsvps WHERE id = ?"
      ).bind(ballotId).first<{ id: string }>();
      targetId = own?.id ?? null;
    }
    // If some other row already answers to this name+household, that row wins the
    // identity — merging into it beats failing on the UNIQUE index.
    if (byKey && byKey.id !== targetId) targetId = byKey.id;

    const hasAttendees = await attendeesColumnExists(env.DB);
    const attendeesJson = JSON.stringify(attendees);
    const picksJson = JSON.stringify(picks);
    const next = { name, household, picks: picksJson, note, attendees: attendeesJson };

    if (targetId) {
      const sets = ["name_key = ?", "name = ?", "household = ?", "party_size = ?", "picks = ?", "note = ?"];
      const vals: unknown[] = [nameKey, name, household, partySize, picksJson, note];
      if (hasAttendees) { sets.push("attendees = ?"); vals.push(attendeesJson); }
      const save = env.DB.prepare(
        `UPDATE reunion_rsvps SET ${sets.join(", ")}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
      ).bind(...vals, targetId);
      await saveBallot(env.DB, save, { column: "id", value: targetId }, next);
      return Response.json(
        { success: true, amended: true, id: targetId, message: "Ballot amended — the stretches have been recounted." },
        { headers: CORS }
      );
    }

    // New ballot. Still an upsert, so two people filing the same name at the same
    // instant can't collide on the UNIQUE index and 500.
    const id = crypto.randomUUID().slice(0, 16);
    const cols = ["id", "name_key", "name", "household", "party_size", "picks", "note"];
    const vals: unknown[] = [id, nameKey, name, household, partySize, picksJson, note];
    if (hasAttendees) { cols.push("attendees"); vals.push(attendeesJson); }
    const updates = cols
      .filter((c) => c !== "id" && c !== "name_key")
      .map((c) => `${c} = excluded.${c}`)
      .concat("updated_at = CURRENT_TIMESTAMP")
      .join(", ");

    const save = env.DB.prepare(
      `INSERT INTO reunion_rsvps (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
       ON CONFLICT(name_key) DO UPDATE SET ${updates}`
    ).bind(...vals);
    await saveBallot(env.DB, save, { column: "name_key", value: nameKey }, next);

    return Response.json({ success: true, amended: false, id, message: "Ballot filed. You're on the roster." }, { headers: CORS });
  }

  return new Response("Method not allowed", { status: 405, headers: CORS });
};
