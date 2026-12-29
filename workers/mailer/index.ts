// Sends the site's mail. It has no public address: the site calls it through a service binding.
import { EmailMessage } from "cloudflare:email";
import { DurableObject } from "cloudflare:workers";

interface Env {
  SEND_EMAIL: SendEmail;
  COUNT: DurableObjectNamespace<MailCount>;
}

// Mails a day (UTC): in all, to one address, and to the captain, who is told of each application.
const PER_DAY = 100;
const PER_ADDRESS = 3;
const CAPTAIN = "burke.ruder@gmail.com";
const PER_CAPTAIN = 20;

interface MailPayload {
  to: string;
  toName: string;
  subject: string;
  html: string;
  text: string;
}

// Only today's counts are kept; the next day starts them again.
export class MailCount extends DurableObject {
  async take(address: string): Promise<boolean> {
    const day = new Date().toISOString().slice(0, 10);
    let sent = await this.ctx.storage.get<{ day: string; total: number; to: Record<string, number> }>("sent");
    if (sent?.day !== day) sent = { day, total: 0, to: {} };
    const already = sent.to[address] ?? 0;
    if (sent.total >= PER_DAY || already >= (address === CAPTAIN ? PER_CAPTAIN : PER_ADDRESS)) return false;
    sent.total += 1;
    sent.to[address] = already + 1;
    await this.ctx.storage.put("sent", sent);
    return true;
  }
}

// One plain address, so that the count is per person.
const ADDRESS = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const oneLine = (value: unknown) => String(value ?? "").replace(/[\r\n]+/g, " ");

function buildRaw(from: string, payload: MailPayload): string {
  const boundary = `----CFBoundary${Date.now()}`;
  return [
    `From: ${from}`,
    `To: ${payload.toName} <${payload.to}>`,
    `Subject: ${payload.subject}`,
    `Message-ID: <${crypto.randomUUID()}@burkeruder.ai>`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset=utf-8`,
    ``,
    payload.text,
    ``,
    `--${boundary}`,
    `Content-Type: text/html; charset=utf-8`,
    ``,
    payload.html,
    ``,
    `--${boundary}--`,
  ].join("\r\n");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const payload = await request.json().catch(() => null) as MailPayload | null;

    if (!payload || typeof payload.to !== "string" || payload.to.length > 254 || !ADDRESS.test(payload.to) || !payload.subject) {
      return new Response(JSON.stringify({ error: "Missing required fields" }), { status: 400 });
    }

    if (!(await env.COUNT.get(env.COUNT.idFromName("all")).take(payload.to.toLowerCase()))) {
      return new Response(JSON.stringify({ error: "Today's limit is reached." }), { status: 429 });
    }

    const from = "dispatch@burkeruder.ai";
    const raw = buildRaw(`Burke Ruder <${from}>`, {
      ...payload,
      toName: oneLine(payload.toName).replace(/[<>]/g, ""),
      subject: oneLine(payload.subject),
    });
    const encoded = new TextEncoder().encode(raw);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    });

    const message = new EmailMessage(from, payload.to, stream);
    await env.SEND_EMAIL.send(message);

    return new Response(JSON.stringify({ success: true }), { status: 200 });
  },
};
