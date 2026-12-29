import { ADMIN_WAIT_MESSAGE, checkAdmin } from "../_shared/admin-gate.ts";
import { MAX_TEXT, readJson, text, tooLong } from "../_shared/input.ts";
import { checkRateLimit, requestIp } from "../_shared/rate-limit.ts";
interface Env { DB: D1Database; ADMIN_TOKEN: string; }

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization" };

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

  if (request.method === "GET") {
    const url = new URL(request.url);
    const admin = url.searchParams.get("pending") === "1" ? await checkAdmin(request, env) : "no";
    if (admin === "wait") return Response.json({ error: ADMIN_WAIT_MESSAGE }, { status: 429, headers: CORS });

    if (admin === "ok") {
      const { results } = await env.DB.prepare(
        "SELECT id, message, author, created_at FROM bottles WHERE approved = 0 ORDER BY created_at DESC"
      ).all();
      return Response.json(results, { headers: CORS });
    }
    const { results } = await env.DB.prepare(
      "SELECT id, message, author, created_at FROM bottles WHERE approved = 1 ORDER BY RANDOM() LIMIT 20"
    ).all();
    return Response.json(results, { headers: CORS });
  }

  if (request.method === "POST") {
    const url = new URL(request.url);
    // Admin approve/reject
    const admin = url.searchParams.get("action") ? await checkAdmin(request, env) : "no";
    if (admin === "wait") return Response.json({ error: ADMIN_WAIT_MESSAGE }, { status: 429, headers: CORS });
    if (admin === "ok") {
      const body = await readJson(request) as { id: string; action: "approve" | "reject" } | null;
      if (!body) return Response.json({ error: "Could not read that request." }, { status: 400, headers: CORS });
      if (body.action === "approve") {
        await env.DB.prepare("UPDATE bottles SET approved = 1 WHERE id = ?").bind(body.id).run();
      } else {
        await env.DB.prepare("DELETE FROM bottles WHERE id = ?").bind(body.id).run();
      }
      return Response.json({ success: true }, { headers: CORS });
    }

    // Public submit
    const body = await readJson(request);
    if (!body) return Response.json({ error: "Could not read that message." }, { status: 400, headers: CORS });
    const message = text(body.message);
    const author = text(body.author);
    if (!message || message.length < 10) {
      return Response.json({ error: "Your message needs at least 10 characters." }, { status: 400, headers: CORS });
    }
    if (message.length > MAX_TEXT.message) {
      return Response.json({ error: "Messages are limited to 500 characters." }, { status: 400, headers: CORS });
    }
    const long = tooLong([["That signature", author, MAX_TEXT.author]]);
    if (long) return Response.json({ error: long }, { status: 400, headers: CORS });
    if (!(await checkRateLimit(env.DB, requestIp(request), "bottle", 5))) {
      return Response.json({ error: "Too many messages from this address. Try again in an hour." }, { status: 429, headers: CORS });
    }
    const id = crypto.randomUUID().slice(0, 16);
    await env.DB.prepare(
      "INSERT INTO bottles (id, message, author) VALUES (?, ?, ?)"
    ).bind(id, message, author || null).run();
    return Response.json({ success: true, message: "Your message has been cast into the deep." }, { headers: CORS });
  }

  return new Response("Method not allowed", { status: 405 });
};
