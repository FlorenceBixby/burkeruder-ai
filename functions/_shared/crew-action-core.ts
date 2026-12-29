import { renderActionPage, renderConfirmPage } from "./action-page.ts";
import { visible } from "../../src/lib/crew-links.ts";
import { NOT_CHECKED, wasChecked } from "./photo-check.ts";

// Emailed approve/reject tokens live this long.
export const TOKEN_TTL_SECONDS = 14 * 24 * 3600;

interface TokenRow { crew_id: string; action: string; used: number; created_at: number }
interface MemberRow { name: string; role: string; approved: number; photo_key: string | null }

const RED = "#C0392B";
const GREY = "#888";
const GREEN = "#2d6a4f";
const DARK_RED = "#6a2d2d";

async function lookup(db: D1Database, token: string) {
  return db
    .prepare("SELECT crew_id, action, used, created_at FROM action_tokens WHERE token = ?")
    .bind(token)
    .first<TokenRow>();
}

function badToken(row: TokenRow | null, now: number): Response | null {
  if (!row) return renderActionPage("Invalid Link", "This link is invalid or has expired.", RED);
  if (row.used) return renderActionPage("Already Used", "This link has already been used.", GREY);
  if (now - row.created_at > TOKEN_TTL_SECONDS) return renderActionPage("Link Expired", "This link has expired.", GREY);
  return null;
}

export const SITE_ORIGIN = "https://burkeruder.ai";

// Is this request a same-site browser request? Modern browsers send Sec-Fetch-Site on
// every request; Origin is the fallback. If neither header is present this is not a
// browser form post, so fail closed (the token alone is not treated as proof of intent).
export function isSameSiteRequest(headers: Headers): boolean {
  const site = headers.get("Sec-Fetch-Site");
  if (site) return site === "same-origin" || site === "none";
  const origin = headers.get("Origin");
  if (origin) return origin === SITE_ORIGIN;
  return false;
}

// Approve an applicant and give them the next position in ONE statement, so two
// approvals can never be handed the same number. Returns the position, or null if
// they were already approved or don't exist.
export async function approveCrewMember(db: D1Database, id: string): Promise<number | null> {
  const res = await db
    .prepare(
      "UPDATE crew SET approved = 1, position = (SELECT COALESCE(MAX(position), 0) + 1 FROM crew WHERE approved = 1) WHERE id = ? AND approved = 0"
    )
    .bind(id)
    .run();
  if ((res.meta?.changes ?? 0) !== 1) return null;
  const row = await db.prepare("SELECT position FROM crew WHERE id = ?").bind(id).first<{ position: number }>();
  return row?.position ?? null;
}

const alreadyApproved = (name: string) => renderActionPage("Already Approved", `${name} is already on the manifest.`, GREEN);

// What to say when the row changed between reading it and writing to it.
async function changedMeanwhile(db: D1Database, id: string, name: string): Promise<Response> {
  const now = await db.prepare("SELECT approved FROM crew WHERE id = ?").bind(id).first<{ approved: number }>();
  return now?.approved === 1 ? alreadyApproved(name) : renderActionPage("Not Found", "This crew member no longer exists.", GREY);
}

// GET: show what would happen and ask for confirmation. Changes NOTHING, so mail
// scanners, link previews and prefetchers that open the link are harmless.
export async function viewAction(db: D1Database, token: string | null, now = Math.floor(Date.now() / 1000), photos?: R2Bucket): Promise<Response> {
  if (!token) return renderActionPage("Invalid Link", "This link is missing a token.", RED);
  const row = await lookup(db, token);
  const bad = badToken(row, now);
  if (bad) return bad;
  const member = await db.prepare("SELECT name, role, approved, photo_key FROM crew WHERE id = ?").bind(row!.crew_id).first<MemberRow>();
  if (!member) return renderActionPage("Not Found", "This crew member no longer exists.", GREY);
  if (member.approved === 1) return alreadyApproved(visible(member.name));

  const approve = row!.action === "approve";
  const unchecked = approve && member.photo_key && !(photos && (await wasChecked(photos, member.photo_key)));
  return renderConfirmPage({
    heading: approve ? "Approve this crew member?" : "Reject this application?",
    note: unchecked ? NOT_CHECKED : undefined,
    message: `${visible(member.name)} — ${visible(member.role)}`,
    buttonLabel: approve ? "Approve" : "Reject",
    color: approve ? GREEN : DARK_RED,
    postPath: `/api/crew-action?t=${encodeURIComponent(token)}`,
  });
}

// POST: perform the action exactly once. The token is claimed atomically
// (UPDATE ... WHERE used = 0), so concurrent or repeated requests cannot both win.
export async function performAction(db: D1Database, token: string | null, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  if (!token) return renderActionPage("Invalid Link", "This link is missing a token.", RED);

  const claim = await db
    .prepare("UPDATE action_tokens SET used = 1 WHERE token = ? AND used = 0 AND created_at >= ?")
    .bind(token, now - TOKEN_TTL_SECONDS)
    .run();
  if ((claim.meta?.changes ?? 0) !== 1) {
    return badToken(await lookup(db, token), now) ?? renderActionPage("Invalid Link", "This link could not be used.", RED);
  }

  const row = (await lookup(db, token))!;
  // Burn the sibling (approve/reject) link for the same applicant.
  await db.prepare("UPDATE action_tokens SET used = 1 WHERE crew_id = ?").bind(row.crew_id).run();

  try {
    const member = await db.prepare("SELECT name, role, approved FROM crew WHERE id = ?").bind(row.crew_id).first<Omit<MemberRow, "photo_key">>();
    if (!member) return renderActionPage("Not Found", "This crew member no longer exists.", GREY);
    const name = visible(member.name);
    // Approved meanwhile, by the other link or on the admin page: neither link applies any more.
    if (member.approved === 1) return alreadyApproved(name);

    if (row.action === "approve") {
      const position = await approveCrewMember(db, row.crew_id);
      if (position === null) return await changedMeanwhile(db, row.crew_id, name);
      return renderActionPage("Welcome Aboard", `${name} has been approved as ${visible(member.role)} — position #${position}.`, GREEN);
    }

    const gone = await db.prepare("DELETE FROM crew WHERE id = ? AND approved = 0").bind(row.crew_id).run();
    if ((gone.meta?.changes ?? 0) !== 1) return await changedMeanwhile(db, row.crew_id, name);
    return renderActionPage("Rejected", `${name}'s application has been rejected and removed.`, DARK_RED);
  } catch {
    // The links were claimed before acting; if the action itself failed, make them usable again.
    await db.prepare("UPDATE action_tokens SET used = 0 WHERE crew_id = ?").bind(row.crew_id).run().catch(() => {});
    return renderActionPage("Something went wrong", "Nothing was changed. Please try the link again.", RED);
  }
}

// Entry point for the POST route: same-site check, then perform.
export async function postAction(db: D1Database, request: Request, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  if (!isSameSiteRequest(request.headers)) return new Response("Forbidden", { status: 403 });
  return performAction(db, new URL(request.url).searchParams.get("t"), now);
}
