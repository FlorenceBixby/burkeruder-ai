import { checkRateLimit, requestIp } from "../_shared/rate-limit.ts";
import { reserveSpend } from "../_shared/spend.ts";
import { MAX_TEXT, readJson, text, tooLong } from "../_shared/input.ts";
import { PUBLIC_CREW_SELECT, toPublicCrew } from "../_shared/crew-public.ts";
import { buildApplicantEmail } from "../_shared/crew-email.ts";
import { IMAGE_MIME, MAX_PHOTO_BYTES, MAX_PHOTO_FORM_BYTES, newPhotoKey, ownPhotoKey, sniffImage } from "../_shared/photo.ts";
import { CHECKED_NOTE, checkPhoto } from "../_shared/photo-check.ts";
import { noteModelAnswer, type ModelOutcome } from "../_shared/model-health.ts";
import { cleanPhoto } from "../_shared/photo-clean.ts";

const BLOCKLIST = [
  "fuck","shit","ass","asshole","bitch","cunt","cock","dick","pussy","bastard",
  "damn","piss","crap","twat","wank","fag","slut","whore","nigger","nigga",
  "retard","spic","kike","chink","wetback","tranny","rape","porn","sex",
  "penis","vagina","boob","tit","nude","naked","horny","dildo","vibrator",
];

function containsProfanity(text: string): boolean {
  if (!text) return false;
  const normalized = text.toLowerCase().replace(/[^a-z0-9\s]/g, "");
  return BLOCKLIST.some((word) => {
    const re = new RegExp(`\\b${word}\\b`);
    return re.test(normalized);
  });
}

function checkFields(...fields: string[]): boolean {
  return fields.some(containsProfanity);
}

interface Env {
  DB: D1Database;
  PHOTOS: R2Bucket;
  ADMIN_TOKEN: string;
  CAP_AI_DAILY?: string | number;
  CAP_AI_MONTHLY?: string | number;
  AI: Ai;
  MAILER: Fetcher;
}

const TEXT_FIELDS = ["name", "role", "site_url", "bio", "twitter", "github", "linkedin", "discord", "instagram", "email"] as const;
type CrewText = Record<(typeof TEXT_FIELDS)[number], string>;

function readFields(get: (field: string) => unknown): CrewText {
  return Object.fromEntries(TEXT_FIELDS.map((f) => [f, text(get(f))])) as CrewText;
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: CORS });
  }

  const textProblem = (f: CrewText): Response | null => {
    const { name, role, bio } = f;
    if (!name || !role) {
      return Response.json({ error: "Name and role are required" }, { status: 400, headers: CORS });
    }
    if (checkFields(name, role, bio)) {
      return Response.json({ error: "The captain doesn't allow that kind of language aboard the Belafonte." }, { status: 400, headers: CORS });
    }
    const long = tooLong([
      ["Your name", name, MAX_TEXT.name],
      ["Your crew role", role, MAX_TEXT.role],
      ["Your site address", f.site_url, MAX_TEXT.site_url],
      ["Your field notes", bio, MAX_TEXT.bio],
      ["Your Twitter / X handle", f.twitter, MAX_TEXT.social],
      ["Your GitHub name", f.github, MAX_TEXT.social],
      ["Your LinkedIn address", f.linkedin, MAX_TEXT.social],
      ["Your Discord name", f.discord, MAX_TEXT.social],
      ["Your Instagram handle", f.instagram, MAX_TEXT.social],
      ["Your email address", f.email, MAX_TEXT.email],
    ]);
    return long ? Response.json({ error: long }, { status: 400, headers: CORS }) : null;
  };

  const tooMany = () =>
    Response.json({ error: "Too many requests. Try again in an hour." }, { status: 429, headers: CORS });

  if (request.method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT ${PUBLIC_CREW_SELECT} FROM crew WHERE approved = 1 ORDER BY created_at DESC`
    ).all<Record<string, unknown>>();
    return Response.json(results.map(toPublicCrew), { headers: CORS });
  }

  if (request.method === "POST") {
    const ip = requestIp(request);
    let fields: CrewText;
    let photo_key: string | null = null;
    let photoChecked = false;

    const ct = request.headers.get("content-type") || "";

    if (ct.includes("multipart/form-data")) {
      if (Number(request.headers.get("Content-Length") ?? 0) > MAX_PHOTO_FORM_BYTES) {
        return Response.json({ error: "Photo must be under 5MB" }, { status: 400, headers: CORS });
      }
      const form = await request.formData();
      fields = readFields((f) => form.get(f));

      // Reject bad text BEFORE touching the photo, so junk requests can't spend a photo check.
      const earlyInvalid = textProblem(fields);
      if (earlyInvalid) return earlyInvalid;
      if (!(await checkRateLimit(env.DB, ip, "crew", 10))) return tooMany();

      // A generated uniform arrives as a reference to an object already stored in OUR R2
      // (see /api/uniform). We never store or render a client-supplied external URL.
      const uniformRef = text(form.get("uniform_url"));
      if (uniformRef) {
        const key = ownPhotoKey(uniformRef);
        if (!key || !(await env.PHOTOS.head(key))) {
          return Response.json({ error: "That photo couldn't be verified. Please upload it again." }, { status: 400, headers: CORS });
        }
        photo_key = key;
      } else {
        const file = form.get("photo") as unknown as File | string | null;
        if (file && typeof file !== "string" && file.size > 0) {
          if (file.size > MAX_PHOTO_BYTES) {
            return Response.json({ error: "Photo must be under 5MB" }, { status: 400, headers: CORS });
          }
          const upload = new Uint8Array(await file.arrayBuffer());
          // Identify the image by its bytes, not by the client's file name or type.
          const kind = sniffImage(upload);
          if (!kind) {
            return Response.json({ error: "Please upload a JPG, PNG or WebP photo." }, { status: 400, headers: CORS });
          }
          // From here on there is only the picture: no place, date or camera.
          const bytes = cleanPhoto(upload, kind);
          if (!bytes) {
            return Response.json({ error: "We couldn't read that photo. Please try another one." }, { status: 400, headers: CORS });
          }
          // Per-IP limit so one visitor can't use up everyone's daily photo checks.
          if (!(await checkRateLimit(env.DB, ip, "crew-photo", 5))) return tooMany();
          // Hard spend cap (Workers AI): refuse the photo rather than run an uncapped or unchecked one.
          const spend = await reserveSpend(env.DB, "ai", env);
          if (!spend.ok) {
            return Response.json({ error: "Photo checks are unavailable right now. Remove the photo to join without one, or try again later." }, { status: 503, headers: CORS });
          }
          let outcome: ModelOutcome = "failed";
          const verdict = await checkPhoto(env.AI, bytes, kind, (o) => { outcome = o; });
          await noteModelAnswer(env.DB, "photo-check", outcome);
          if (verdict === "refused") {
            return Response.json({ error: "The captain reviewed your photo and respectfully declined." }, { status: 400, headers: CORS });
          }
          const key = newPhotoKey(kind);
          photoChecked = verdict === "passed";
          await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: IMAGE_MIME[kind] }, customMetadata: photoChecked ? CHECKED_NOTE : {} });
          photo_key = key;
        }
      }
    } else {
      const body = await readJson(request);
      if (!body) return Response.json({ error: "Could not read that application." }, { status: 400, headers: CORS });
      fields = readFields((f) => body[f]);

      const invalid = textProblem(fields);
      if (invalid) return invalid;
      if (!(await checkRateLimit(env.DB, ip, "crew", 10))) return tooMany();
    }

    const { name, role, site_url, bio, twitter, github, linkedin, discord, instagram, email } = fields;
    const id = crypto.randomUUID().slice(0, 16);
    await env.DB.prepare(
      "INSERT INTO crew (id, name, role, site_url, photo_key, bio, twitter, github, linkedin, discord, instagram, email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, name, role, site_url || null, photo_key, bio || null,
      twitter || null, github || null, linkedin || null, discord || null, instagram || null, email || null
    ).run();

    // Notify Burke with one-time approve/reject tokens
    try {
      const base = "https://burkeruder.ai";
      const approveToken = crypto.randomUUID();
      const rejectToken  = crypto.randomUUID();
      const now = Math.floor(Date.now() / 1000);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO action_tokens (token, crew_id, action, used, created_at) VALUES (?, ?, 'approve', 0, ?)").bind(approveToken, id, now),
        env.DB.prepare("INSERT INTO action_tokens (token, crew_id, action, used, created_at) VALUES (?, ?, 'reject', 0, ?)").bind(rejectToken, id, now),
      ]);
      const approveUrl = `${base}/api/crew-action?t=${approveToken}`;
      const rejectUrl  = `${base}/api/crew-action?t=${rejectToken}`;
      const photoSrc = photo_key ? `${base}/api/photos/${photo_key.replace("crew/", "")}` : null;
      const mail = buildApplicantEmail({ name, role, bio, email, links: fields, photoSrc, photoChecked, approveUrl, rejectUrl });
      const sent = await env.MAILER.fetch("https://burkeruder-mailer.burkeruder.workers.dev/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "crew-note", to: "burke.ruder@gmail.com", toName: "Burke", ...mail }),
      });
      if (!sent.ok) console.error(`A crew note was not sent (${sent.status}).`);
    } catch { console.error("A crew note was not sent."); } // the application is kept either way

    return Response.json({ success: true, id, message: "You're on the manifest — pending captain's approval." }, { headers: CORS });
  }

  return new Response("Method not allowed", { status: 405 });
};
