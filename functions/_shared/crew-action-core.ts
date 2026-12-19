import { renderActionPage, renderConfirmPage } from "./action-page.ts";

// Emailed approve/reject tokens live this long.
export const TOKEN_TTL_SECONDS = 14 * 24 * 3600;

interface TokenRow { crew_id: string; action: string; used: number; created_at: number }
interface MemberRow { name: string; role: string; approved: number }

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

// GET: show what would happen and ask for confirmation. Changes NOTHING, so mail
// scanners, link previews and prefetchers that open the link are harmless.
export async function viewAction(db: D1Database, token: string | null, now = Math.floor(Date.now() / 1000)): Promise<Response> {
  if (!token) return renderActionPage("Invalid Link", "This link is missing a token.", RED);
  const row = await lookup(db, token);
  const bad = badToken(row, now);
  if (bad) return bad;
  const member = await db.prepare("SELECT name, role, approved FROM crew WHERE id = ?").bind(row!.crew_id).first<MemberRow>();
  if (!member) return renderActionPage("Not Found", "This crew member no longer exists.", GREY);

  const approve = row!.action === "approve";
  return renderConfirmPage({
    heading: approve ? "Approve this crew member?" : "Reject this application?",
    message: `${member.name} — ${member.role}`,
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

  const member = await db.prepare("SELECT name, role, approved FROM crew WHERE id = ?").bind(row.crew_id).first<MemberRow>();
  if (!member) return renderActionPage("Not Found", "This crew member no longer exists.", GREY);

  if (row.action === "approve") {
    if (member.approved === 1) return renderActionPage("Already Approved", `${member.name} is already on the manifest.`, GREEN);
    // One statement, so two approvals can't be handed the same position.
    await db
      .prepare(
        "UPDATE crew SET approved = 1, position = (SELECT COALESCE(MAX(position), 0) + 1 FROM crew WHERE approved = 1) WHERE id = ? AND approved = 0"
      )
      .bind(row.crew_id)
      .run();
    const after = await db.prepare("SELECT position FROM crew WHERE id = ?").bind(row.crew_id).first<{ position: number }>();
    return renderActionPage("Welcome Aboard", `${member.name} has been approved as ${member.role} — position #${after?.position}.`, GREEN);
  }

  await db.prepare("DELETE FROM crew WHERE id = ?").bind(row.crew_id).run();
  return renderActionPage("Rejected", `${member.name}'s application has been rejected and removed.`, DARK_RED);
}
