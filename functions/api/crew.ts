import { checkRateLimit } from "../_shared/rate-limit";
import { reserveSpend } from "../_shared/spend";
import { PUBLIC_CREW_SELECT, toPublicCrew } from "../_shared/crew-public";
import { buildApplicantEmail } from "../_shared/crew-email";
import { IMAGE_MIME, MAX_PHOTO_BYTES, newPhotoKey, ownPhotoKey, sniffImage } from "../_shared/photo";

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

async function isImageSafe(ai: Ai, bytes: Uint8Array): Promise<boolean> {
  try {
    const result = await (ai as any).run("@cf/llava-hf/llava-1.5-7b-hf", {
      image: Array.from(bytes),
      prompt: "Does this image contain nudity, explicit sexual content, or graphic violence? Answer with only the word 'yes' or 'no'.",
      max_tokens: 5,
    });
    const answer = (result?.description ?? result?.response ?? "").toLowerCase();
    return !answer.startsWith("yes");
  } catch {
    return true; // fail open — manual approval is the backstop
  }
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

  const textProblem = (name: string, role: string, bio: string): Response | null => {
    if (!name || !role) {
      return Response.json({ error: "Name and role are required" }, { status: 400, headers: CORS });
    }
    if (checkFields(name, bio)) {
      return Response.json({ error: "The captain doesn't allow that kind of language aboard the Belafonte." }, { status: 400, headers: CORS });
    }
    return null;
  };

  if (request.method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT ${PUBLIC_CREW_SELECT} FROM crew WHERE approved = 1 ORDER BY created_at DESC`
    ).all<Record<string, unknown>>();
    return Response.json(results.map(toPublicCrew), { headers: CORS });
  }

  if (request.method === "POST") {
    let name: string, role: string, site_url: string, bio: string;
    let twitter: string, github: string, linkedin: string, discord: string, instagram: string, email: string;
    let photo_key: string | null = null;

    const ct = request.headers.get("content-type") || "";

    if (ct.includes("multipart/form-data")) {
      const form = await request.formData();
      name      = (form.get("name") as string)?.trim();
      role      = (form.get("role") as string)?.trim();
      site_url  = (form.get("site_url") as string)?.trim();
      bio       = (form.get("bio") as string)?.trim();
      twitter   = (form.get("twitter") as string)?.trim();
      github    = (form.get("github") as string)?.trim();
      linkedin  = (form.get("linkedin") as string)?.trim();
      discord   = (form.get("discord") as string)?.trim();
      instagram = (form.get("instagram") as string)?.trim();
      email     = (form.get("email") as string)?.trim();

      // Reject bad text BEFORE touching the photo, so junk requests can't spend a photo check.
      const earlyInvalid = textProblem(name, role, bio);
      if (earlyInvalid) return earlyInvalid;

      // A generated uniform arrives as a reference to an object already stored in OUR R2
      // (see /api/uniform). We never store or render a client-supplied external URL.
      const uniformRef = form.get("uniform_url") as string | null;
      if (uniformRef) {
        const key = ownPhotoKey(uniformRef);
        if (!key || !(await env.PHOTOS.head(key))) {
          return Response.json({ error: "That photo couldn't be verified. Please upload it again." }, { status: 400, headers: CORS });
        }
        photo_key = key;
      } else {
        const file = form.get("photo") as File | null;
        if (file && file.size > 0) {
          if (file.size > MAX_PHOTO_BYTES) {
            return Response.json({ error: "Photo must be under 5MB" }, { status: 400, headers: CORS });
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          // Identify the image by its bytes, not by the client's file name or type.
          const kind = sniffImage(bytes);
          if (!kind) {
            return Response.json({ error: "Please upload a JPG, PNG or WebP photo." }, { status: 400, headers: CORS });
          }
          // Per-IP limit so one visitor can't use up everyone's daily photo checks.
          const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
          if (!(await checkRateLimit(env.DB, ip, "crew-photo", 5))) {
            return Response.json({ error: "Too many requests. Try again in an hour." }, { status: 429, headers: CORS });
          }
          // Hard spend cap (Workers AI): refuse the photo rather than run an uncapped or unchecked one.
          const spend = await reserveSpend(env.DB, "ai", env);
          if (!spend.ok) {
            return Response.json({ error: "Photo checks are unavailable right now. Remove the photo to join without one, or try again later." }, { status: 503, headers: CORS });
          }
          const safe = await isImageSafe(env.AI, bytes);
          if (!safe) {
            return Response.json({ error: "The captain reviewed your photo and respectfully declined." }, { status: 400, headers: CORS });
          }
          const key = newPhotoKey(kind);
          await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: IMAGE_MIME[kind] } });
          photo_key = key;
        }
      }
    } else {
      const body = await request.json() as Record<string, string>;
      name      = body.name?.trim();
      role      = body.role?.trim();
      site_url  = body.site_url?.trim();
      bio       = body.bio?.trim();
      twitter   = body.twitter?.trim();
      github    = body.github?.trim();
      linkedin  = body.linkedin?.trim();
      discord   = body.discord?.trim();
      instagram = body.instagram?.trim();
      email     = body.email?.trim();
    }

    const invalid = textProblem(name, role, bio);
    if (invalid) return invalid;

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
      const mail = buildApplicantEmail({ name, role, bio, email, twitter, photoSrc, approveUrl, rejectUrl });
      await env.MAILER.fetch("https://burkeruder-mailer.burkeruder.workers.dev/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "burke.ruder@gmail.com", toName: "Burke", ...mail }),
      });
    } catch (_) { /* don't fail the submission if email errors */ }

    return Response.json({ success: true, id, message: "You're on the manifest — pending captain's approval." }, { headers: CORS });
  }

  return new Response("Method not allowed", { status: 405 });
};
