// Nightly copy of the site's database and crew photos into a private bucket.
// It reads both through its bindings, so no key is stored anywhere. docs/RESTORE.md says
// how to check on it and how to use a copy.

import { DATABASE_PREFIX, databaseKey, dumpDatabase, expiredCopies } from "./dump.ts";

export interface Env {
  DB: D1Database;
  PHOTOS: R2Bucket;
  BACKUPS: R2Bucket;
}

const KEEP_DAYS = 30;
const KEEP_NEWEST = 7;
const PHOTO_PREFIX = "photos/";
const STATUS = "status.json";
// There only while something is wrong. Two lines a person can act on.
const URGENT = "urgent.json";

export interface Status {
  ok: boolean;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  problem?: string;
  database?: { key: string; bytes: number; sha256: string; counts: Record<string, number> };
  photos?: { live: number; copied: number };
  /** Copies whose original is gone from the site, and the day that was first seen. */
  photosGone?: Record<string, string>;
}

const json = { httpMetadata: { contentType: "application/json" } };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

async function listAll(bucket: R2Bucket, prefix = ""): Promise<Map<string, number>> {
  const found = new Map<string, number>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    for (const o of page.objects) found.set(o.key, o.size);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return found;
}

async function readStatus(bucket: R2Bucket): Promise<Status | null> {
  const saved = await bucket.get(STATUS);
  try { return saved ? await saved.json<Status>() : null; } catch { return null; }
}

async function copyDatabase(env: Env, now: Date): Promise<Status["database"]> {
  const dump = await dumpDatabase(env.DB, now);
  const key = databaseKey(now);
  await env.BACKUPS.put(key, dump.sql, { httpMetadata: { contentType: "application/sql" } });
  const size = (await env.BACKUPS.head(key))?.size;
  if (size !== dump.bytes) throw new Error(`the stored copy is ${size ?? "missing"}, expected ${dump.bytes} bytes`);
  // Old copies go only after the new one is proven.
  const old = expiredCopies([...(await listAll(env.BACKUPS, DATABASE_PREFIX)).keys()], now, KEEP_DAYS, KEEP_NEWEST);
  if (old.length) await env.BACKUPS.delete(old);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(dump.sql)));
  return { key, bytes: dump.bytes, sha256: Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join(""), counts: dump.counts };
}

// A photo never changes once stored, so each is copied once. When one is removed from the
// site its copy stays 30 more days, then goes too.
async function copyPhotos(env: Env, now: Date, goneBefore: Record<string, string>) {
  const live = await listAll(env.PHOTOS);
  const saved = await listAll(env.BACKUPS, PHOTO_PREFIX);
  let copied = 0;
  for (const [key, size] of live) {
    if (saved.get(PHOTO_PREFIX + key) === size) continue;
    const photo = await env.PHOTOS.get(key);
    if (!photo) continue; // removed since the list was read
    await env.BACKUPS.put(PHOTO_PREFIX + key, photo.body, { httpMetadata: photo.httpMetadata });
    if ((await env.BACKUPS.head(PHOTO_PREFIX + key))?.size !== photo.size) throw new Error("a photo didn't copy whole");
    copied++;
  }
  const gone: Record<string, string> = {};
  const today = now.toISOString().slice(0, 10);
  const cutoff = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const copy of saved.keys()) {
    const key = copy.slice(PHOTO_PREFIX.length);
    if (live.has(key)) continue;
    const since = goneBefore[key] ?? today;
    if (since < cutoff) await env.BACKUPS.delete(copy);
    else gone[key] = since;
  }
  return { photos: { live: live.size, copied }, photosGone: gone };
}

export async function runBackup(env: Env, now: Date): Promise<Status> {
  const before = await readStatus(env.BACKUPS).catch(() => null);
  const status: Status = { ...before, ok: false };
  const problems: string[] = [];
  // One failing must not stop the other.
  try { status.database = await copyDatabase(env, now); } catch (e) { problems.push(`database: ${message(e)}`); }
  try { Object.assign(status, await copyPhotos(env, now, before?.photosGone ?? {})); } catch (e) { problems.push(`photos: ${message(e)}`); }

  if (problems.length === 0) {
    Object.assign(status, { ok: true, lastSuccessAt: now.toISOString() });
    delete status.problem;
    await env.BACKUPS.put(STATUS, JSON.stringify(status, null, 2), json);
    await env.BACKUPS.delete(URGENT);
    console.log(JSON.stringify({ backup: "ok", database: status.database, photos: status.photos }));
    return status;
  }

  Object.assign(status, { lastFailureAt: now.toISOString(), problem: problems.join("; ") });
  const urgent = {
    subject: "URGENT: the burkeruder.ai backup failed",
    broke: `The nightly copy failed (${status.problem}). Last good copy: ${status.lastSuccessAt ?? "none yet"}.`,
    needed: "Ask the Master session to follow \"When it fails\" in docs/RESTORE.md.",
  };
  console.error(JSON.stringify(urgent));
  await env.BACKUPS.put(STATUS, JSON.stringify(status, null, 2), json).catch(() => {});
  await env.BACKUPS.put(URGENT, JSON.stringify(urgent, null, 2), json).catch(() => {});
  // The run itself fails, so it also shows as an error in Cloudflare.
  throw new Error(urgent.broke);
}

export default {
  async scheduled(_event, env) {
    await runBackup(env, new Date());
  },
} satisfies ExportedHandler<Env>;
