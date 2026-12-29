import { ADMIN_WAIT_MESSAGE, checkAdmin } from "../_shared/admin-gate.ts";
import { approveCrewMember } from "../_shared/crew-action-core.ts";
import { modelHealth } from "../_shared/model-health.ts";
import { MAX_TEXT, readJson, text, tooLong } from "../_shared/input.ts";
import { wasChecked } from "../_shared/photo-check.ts";
interface Env { DB: D1Database; PHOTOS: R2Bucket; ADMIN_TOKEN: string; }

// Same-origin only: the admin page is served from this site, so no CORS headers are sent.
const CORS = { "Cache-Control": "no-store" };

// A removal must say it was asked about. A page from before that wipes the refusal's message as it
// reloads the list, so the refusal also makes its reloads fail for a short while, which such a page
// does show. A page that asks says so with each load, and is not affected.
const REMOVALS = ["reject", "remove", "delete"];
const RELOAD = "Reload this page and try again.";
const MARK = "admin_reload=1; Max-Age=30; Path=/api/admin; HttpOnly; Secure; SameSite=Strict";

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const url = new URL(request.url);

  const admin = await checkAdmin(request, env);
  if (admin === "wait") return Response.json({ error: ADMIN_WAIT_MESSAGE }, { status: 429, headers: CORS });
  if (admin !== "ok") return new Response("Unauthorized", { status: 401 });

  const section = url.searchParams.get("section") ?? "crew";

  if (request.method === "GET") {
    if (request.headers.get("X-Console") !== "asks" && /(^|;\s*)admin_reload=1(;|$)/.test(request.headers.get("Cookie") ?? "")) {
      return Response.json({ message: RELOAD }, { status: 409, headers: CORS });
    }
    if (section === "crew") {
      const { results } = await env.DB.prepare(
        "SELECT id, name, role, site_url, photo_key, bio, email, twitter, github, linkedin, discord, instagram, created_at FROM crew WHERE approved = 0 ORDER BY created_at DESC"
      ).all<{ photo_key: string | null }>();
      const waiting = await Promise.all(results.map(async (m) => ({ ...m, photo_checked: !!m.photo_key && (await wasChecked(env.PHOTOS, m.photo_key)) })));
      return Response.json(waiting, { headers: CORS });
    }
    if (section === "approved-crew") {
      const { results } = await env.DB.prepare(
        "SELECT id, name, role, photo_key, bio, email, twitter, position, created_at FROM crew WHERE approved = 1 ORDER BY position ASC"
      ).all();
      return Response.json(results, { headers: CORS });
    }
    if (section === "bottles") {
      const { results } = await env.DB.prepare(
        "SELECT id, message, author, approved, created_at FROM bottles ORDER BY approved, created_at DESC"
      ).all();
      return Response.json(results, { headers: CORS });
    }
    if (section === "subscribers") {
      const { results } = await env.DB.prepare(
        "SELECT id, name, email, confirmed, created_at FROM subscribers ORDER BY created_at DESC"
      ).all();
      return Response.json(results, { headers: CORS });
    }
    if (section === "log") {
      const { results } = await env.DB.prepare(
        "SELECT id, day, title, body, published, created_at FROM log_entries ORDER BY day DESC"
      ).all();
      return Response.json(results, { headers: CORS });
    }
    if (section === "models") return Response.json(await modelHealth(env.DB), { headers: CORS });
    return Response.json({ error: "Unknown section" }, { status: 400, headers: CORS });
  }

  if (request.method === "POST") {
    // Each change names the state the list showed, so a repeat or an out-of-date page changes nothing.
    const changes = async (sql: string, id: unknown) => ((await env.DB.prepare(sql).bind(id).run()).meta?.changes ?? 0) > 0;
    const nothing = () => Response.json({ message: "Nothing changed: it was already dealt with." }, { status: 409, headers: CORS });

    const body = await readJson(request) as { id?: string; action?: string; day?: number; title?: string; body?: string; published?: boolean; asked?: boolean } | null;
    if (!body) return Response.json({ error: "Could not read that request." }, { status: 400, headers: CORS });

    if (REMOVALS.includes(body.action ?? "") && body.asked !== true) {
      return Response.json({ message: RELOAD }, { status: 409, headers: { ...CORS, "Set-Cookie": MARK } });
    }

    if (section === "crew" || section === "approved-crew") {
      const { id, action } = body;
      if (action === "approve") {
        const position = await approveCrewMember(env.DB, id as string);
        if (position === null) return nothing();
        return Response.json({ success: true, message: "Crew member approved.", position }, { headers: CORS });
      }
      if (action === "reject" || action === "remove") {
        if (!(await changes(`DELETE FROM crew WHERE id = ? AND approved = ${action === "remove" ? 1 : 0}`, id))) return nothing();
        return Response.json({ success: true, message: action === "remove" ? "Crew member removed." : "Crew member rejected." }, { headers: CORS });
      }
    }

    if (section === "bottles") {
      const { id, action } = body;
      if (action === "approve") {
        if (!(await changes("UPDATE bottles SET approved = 1 WHERE id = ? AND approved = 0", id))) return nothing();
        return Response.json({ success: true }, { headers: CORS });
      }
      // "reject" throws away a waiting bottle; "remove" takes down a published one.
      if (action === "reject" || action === "remove") {
        if (!(await changes(`DELETE FROM bottles WHERE id = ? AND approved = ${action === "remove" ? 1 : 0}`, id))) return nothing();
        return Response.json({ success: true }, { headers: CORS });
      }
    }

    if (section === "log") {
      if (body.action === "publish") {
        if (!(await changes("UPDATE log_entries SET published = 1 WHERE id = ? AND published = 0", body.id))) return nothing();
        return Response.json({ success: true }, { headers: CORS });
      }
      if (body.action === "unpublish") {
        if (!(await changes("UPDATE log_entries SET published = 0 WHERE id = ? AND published = 1", body.id))) return nothing();
        return Response.json({ success: true }, { headers: CORS });
      }
      if (body.action === "delete") {
        if (!(await changes("DELETE FROM log_entries WHERE id = ?", body.id))) return nothing();
        return Response.json({ success: true }, { headers: CORS });
      }
      // Create new entry
      if (body.day && body.title && body.body) {
        const long = tooLong([["The title", text(body.title), MAX_TEXT.logTitle], ["The entry", text(body.body), MAX_TEXT.logBody]]);
        if (long) return Response.json({ error: long }, { status: 400, headers: CORS });
        const id = crypto.randomUUID().slice(0, 16);
        // One statement, so the same entry sent twice is kept once.
        const added = await env.DB.prepare(
          "INSERT INTO log_entries (id, day, title, body, published) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM log_entries WHERE day = ? AND title = ? AND body = ?)"
        ).bind(id, body.day, body.title, body.body, body.published ? 1 : 0, body.day, body.title, body.body).run();
        if (!added.meta?.changes) return Response.json({ success: true, message: "That entry is already there." }, { headers: CORS });
        return Response.json({ success: true, id }, { headers: CORS });
      }
    }
  }

  return new Response("Method not allowed", { status: 405 });
};
