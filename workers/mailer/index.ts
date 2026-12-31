// Sends the site's mail. It has no public address: the site calls it through a service binding.
import { EmailMessage } from "cloudflare:email";
import { DurableObject } from "cloudflare:workers";

interface Env {
  SEND_EMAIL: SendEmail;
  COUNT: DurableObjectNamespace<MailCount>;
}

// Mails a day (UTC). The captain's notes about applications have room of their own; everything
// else is visitors' mail.
const CAPTAIN = "burke.ruder@gmail.com";
const PER_DAY = { notes: 20, visitors: 80 };
const PER_ADDRESS = 3; // visitors' mail to one address

interface MailPayload {
  kind?: string;
  to: string;
  toName: string;
  subject: string;
  html: string;
  text: string;
}

// Only today's counts are kept; the next day starts them again.
interface Sent { day: string; notes: number; visitors: number; to: Record<string, number> }

export class MailCount extends DurableObject {
  // Takes a place before sending, so that many at once can't pass the limit. Returns its day.
  async take(address: string, note: boolean): Promise<string | null> {
    const day = new Date().toISOString().slice(0, 10);
    let sent = await this.ctx.storage.get<Sent>("sent");
    if (sent?.day !== day) sent = { day, notes: 0, visitors: 0, to: {} };
    const room = note ? "notes" : "visitors";
    if (sent[room] >= PER_DAY[room] || (!note && (sent.to[address] ?? 0) >= PER_ADDRESS)) return null;
    sent[room] += 1;
    if (!note) sent.to[address] = (sent.to[address] ?? 0) + 1;
    await this.ctx.storage.put("sent", sent);
    return day;
  }

  // For a mail that wasn't sent. A place from an earlier day is already gone.
  async giveBack(day: string, address: string, note: boolean): Promise<void> {
    const sent = await this.ctx.storage.get<Sent>("sent");
    if (sent?.day !== day) return;
    sent[note ? "notes" : "visitors"] -= 1;
    if (!note) sent.to[address] -= 1;
    await this.ctx.storage.put("sent", sent);
  }
}

// One plain address, so that the count is per person.
const ADDRESS = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const oneLine = (value: unknown) => String(value ?? "").replace(/[\r\n]+/g, " ");

// A heading is plain ASCII. Anything else travels as encoded words (RFC 2047), a few characters
// each and never half of one, on folded lines.
const needsEncoding = (value: string) => /[^\x20-\x7e]/.test(value) || value.includes("=?");
function encodedWords(value: string): string {
  const parts = [""];
  for (const char of value) {
    if (new TextEncoder().encode(parts[parts.length - 1] + char).length > 45) parts.push("");
    parts[parts.length - 1] += char;
  }
  return parts.map((part) => `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(part)))}?=`).join("\r\n ");
}
const subjectText = (value: string) => (needsEncoding(value) ? encodedWords(value) : value);
// A name before an address: quoted when it holds a comma or other sign with a meaning there.
function displayName(value: string): string {
  if (needsEncoding(value)) return encodedWords(value);
  return /^[\w !#$%&'*+/=?^`{|}~-]*$/.test(value) ? value : `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

function buildRaw(from: string, payload: MailPayload): string {
  const boundary = `----CFBoundary${Date.now()}`;
  return [
    `From: ${from}`,
    `To: ${displayName(oneLine(payload.toName))} <${payload.to}>`,
    `Subject: ${subjectText(oneLine(payload.subject))}`,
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

    const address = payload.to.toLowerCase();
    // The captain's note about an application, as the site names it.
    const note = payload.kind === "crew-note" && address === CAPTAIN;
    // Without the send binding, mail is switched off (README.md).
    if (!env.SEND_EMAIL) {
      if (note) console.error("A crew note was dropped: mail is switched off.");
      return answer(503, "Mail is switched off.");
    }
    const count = env.COUNT.get(env.COUNT.idFromName("all"));
    const day = await count.take(address, note);
    if (!day) {
      if (note) console.error(`A crew note was dropped: today's ${PER_DAY.notes} are used.`);
      return answer(429, "Today's limit is reached.");
    }

    try {
      const from = "dispatch@burkeruder.ai";
      const encoded = new TextEncoder().encode(buildRaw(`Burke Ruder <${from}>`, payload));
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoded);
          controller.close();
        },
      });
      await env.SEND_EMAIL.send(new EmailMessage(from, payload.to, stream));
    } catch (error) {
      await count.giveBack(day, address, note);
      console.error(`${note ? "A crew note was dropped: it could not be sent." : "A mail could not be sent."} ${errorCode(error)}`);
      return answer(502, "The mail could not be sent.");
    }

    return new Response(JSON.stringify({ success: true }), { status: 200 });
  },
};

// Cloudflare's code for what went wrong. Its text is left out: it could name an address.
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code) ? code : "(no code)";
}

const answer = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });
