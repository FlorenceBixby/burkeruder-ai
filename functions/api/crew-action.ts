import { renderActionPage } from "../_shared/action-page";

interface Env {
  DB: D1Database;
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const t = url.searchParams.get("t");

  if (!t) return renderActionPage("Invalid Link", "This link is missing a token.", "#C0392B");

  const tokenRow = await env.DB.prepare(
    "SELECT crew_id, action, used FROM action_tokens WHERE token = ?"
  ).bind(t).first<{ crew_id: string; action: string; used: number }>();

  if (!tokenRow) return renderActionPage("Invalid Link", "This link is invalid or has expired.", "#C0392B");
  if (tokenRow.used) return renderActionPage("Already Used", "This link has already been used.", "#888");

  const { crew_id, action } = tokenRow;

  const member = await env.DB.prepare(
    "SELECT name, role, approved FROM crew WHERE id = ?"
  ).bind(crew_id).first<{ name: string; role: string; approved: number }>();

  if (!member) return renderActionPage("Not Found", "This crew member no longer exists.", "#888");

  // Mark token used regardless of outcome
  await env.DB.prepare("UPDATE action_tokens SET used = 1 WHERE token = ?").bind(t).run();

  if (action === "approve") {
    if (member.approved === 1) return renderActionPage("Already Approved", `${member.name} is already on the manifest.`, "#2d6a4f");
    const count = await env.DB.prepare("SELECT COUNT(*) as c FROM crew WHERE approved = 1").first<{ c: number }>();
    const position = (count?.c ?? 0) + 1;
    await env.DB.prepare("UPDATE crew SET approved = 1, position = ? WHERE id = ?").bind(position, crew_id).run();
    return renderActionPage("Welcome Aboard", `${member.name} has been approved as ${member.role} — position #${position}.`, "#2d6a4f");
  }

  await env.DB.prepare("DELETE FROM crew WHERE id = ?").bind(crew_id).run();
  return renderActionPage("Rejected", `${member.name}'s application has been rejected and removed.`, "#6a2d2d");
};
