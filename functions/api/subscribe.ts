import { escapeHtml, headerSafe } from "../_shared/html.ts";
import { MAX_TEXT, readJson, text, tooLong } from "../_shared/input.ts";
import { checkRateLimit, requestIp } from "../_shared/rate-limit.ts";

interface Env {
  DB: D1Database;
  MAILER: Fetcher;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const body = await readJson(request);
  if (!body) return Response.json({ error: "Could not read that form." }, { status: 400, headers: CORS });
  const name = headerSafe(text(body.name));
  const email = text(body.email).toLowerCase();

  if (!name || !email) {
    return Response.json({ error: "Name and email are required." }, { status: 400, headers: CORS });
  }
  const long = tooLong([["Your name", name, MAX_TEXT.name], ["Your email address", email, MAX_TEXT.email]]);
  if (long) return Response.json({ error: long }, { status: 400, headers: CORS });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ error: "That doesn't look like a valid email." }, { status: 400, headers: CORS });
  }

  if (!(await checkRateLimit(env.DB, requestIp(request), "subscribe", 5))) {
    return Response.json({ error: "Too many sign-ups from this address. Try again in an hour." }, { status: 429, headers: CORS });
  }

  const existing = await env.DB.prepare(
    "SELECT id, name, confirmed, confirm_token FROM subscribers WHERE email = ?"
  ).bind(email).first<{ id: string; name: string; confirmed: number; confirm_token: string | null }>();

  // Someone already subscribed gets the same mail and the same answer, so the answer is true and
  // doesn't say who is subscribed. Their name stays as they gave it.
  const addressee = existing?.confirmed ? existing.name : name;

  // A link still waiting is sent again, so every mail that arrived keeps working, also when this one
  // can't be sent. A used link was cleared (confirm.ts), so it gets a new one.
  const token = existing?.confirm_token ?? crypto.randomUUID();
  const id = existing?.id ?? crypto.randomUUID().slice(0, 16);

  if (existing) {
    await env.DB.prepare("UPDATE subscribers SET name = ?, confirm_token = ? WHERE id = ?").bind(addressee, token, id).run();
  } else {
    await env.DB.prepare(
      "INSERT INTO subscribers (id, name, email, confirm_token) VALUES (?, ?, ?, ?)"
    ).bind(id, name, email, token).run();
  }

  const confirmUrl = `https://burkeruder.ai/api/confirm?token=${token}`;

  const html = `
<div style="font-family:'Courier New',monospace;background:#040a18;color:#F5F0E8;padding:48px;max-width:560px;margin:0 auto;">
  <div style="border-top:3px solid #C0392B;border-bottom:3px solid #C0392B;padding:4px 12px;display:inline-block;font-size:11px;letter-spacing:0.3em;text-transform:uppercase;color:#C0392B;margin-bottom:32px;">
    Official Dispatch — Belafonte Command
  </div>
  <h1 style="font-family:Georgia,serif;font-style:italic;font-size:28px;margin:0 0 16px;color:#F5F0E8;">
    Welcome aboard, ${escapeHtml(addressee)}.
  </h1>
  <p style="line-height:1.8;color:#aaa;font-size:14px;margin-bottom:32px;">
    You've requested a berth on The Belafonte Dispatch — our monthly communiqué of new expeditions,
    photographs, crew dispatches, and deep-sea discoveries.<br><br>
    Confirm your berth by clicking the button below. If you didn't request this,
    simply ignore it and the form will self-destruct in 72 hours.
  </p>
  <a href="${confirmUrl}" style="display:inline-block;padding:14px 36px;background:#C0392B;color:#F5F0E8;text-decoration:none;font-size:12px;letter-spacing:0.25em;text-transform:uppercase;">
    → Confirm My Berth
  </a>
  <p style="margin-top:48px;font-size:11px;color:#666;font-style:italic;">
    "This message will self-destruct." — Steve Zissou<br>
    <a href="${confirmUrl}" style="color:#7fb5b0;font-size:10px;">${confirmUrl}</a>
  </p>
</div>`;

  // Call the mailer Worker via service binding
  const sent = await env.MAILER.fetch("https://mailer/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "signup",
      to: email,
      toName: addressee,
      subject: "Confirm your berth aboard The Belafonte Dispatch",
      html,
      text: `Welcome aboard, ${addressee}.\n\nConfirm your berth:\n${confirmUrl}\n\n— Steve Zissou`,
    }),
  }).then((res) => res.ok, () => false);

  if (!sent) {
    return Response.json({ error: "That didn't go through. Check the address or try again later." }, { status: 503, headers: CORS });
  }

  return Response.json({ success: true, message: "Check your inbox to confirm your berth." }, { headers: CORS });
};
