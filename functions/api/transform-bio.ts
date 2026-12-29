import { readJson, text } from "../_shared/input.ts";
import { noteModelAnswer } from "../_shared/model-health.ts";
import { checkRateLimit, requestIp } from "../_shared/rate-limit.ts";
import { CAP_MESSAGE, reserveSpend } from "../_shared/spend.ts";

interface Env {
  ANTHROPIC_API_KEY: string;
  DB: D1Database;
  CAP_FAL_DAILY?: string | number;
  CAP_FAL_MONTHLY?: string | number;
  CAP_ANTHROPIC_DAILY?: string | number;
  CAP_ANTHROPIC_MONTHLY?: string | number;
}

// The one place the bio tool's model is named. To check it is still offered, find the name under
// "Model status" at https://platform.claude.com/docs/en/about-claude/model-deprecations
// The admin page shows its last good answer. Read on 2026-12-29: that page says "not sooner than
// October 15, 2026" for this model, so a retirement can be announced any day, with 60 days' notice.
const MODEL = "claude-haiku-4-5-20251001";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const BIO_FAILED = "We couldn't rewrite your bio just now. Please try again later.";

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const allowed = await checkRateLimit(env.DB, requestIp(request), "transform-bio", 10);
  if (!allowed) {
    return Response.json({ error: "Too many requests. Try again later." }, { status: 429, headers: CORS });
  }

  const bio = text((await readJson(request))?.bio);
  if (!bio) {
    return Response.json({ error: "No bio provided." }, { status: 400, headers: CORS });
  }
  if (bio.length > 1000) {
    return Response.json({ error: "Please keep your bio under 1000 characters." }, { status: 400, headers: CORS });
  }

  // Hard spend cap (Anthropic): refuse before any paid call is made. Fails closed.
  const spend = await reserveSpend(env.DB, "anthropic", env);
  if (!spend.ok) return Response.json({ error: CAP_MESSAGE }, { status: 503, headers: CORS });

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 300,
      messages: [
        {
          role: "user",
          content: `Rewrite the following bio in the style of a Wes Anderson film — precise, deadpan, whimsical, slightly melancholic, with meticulous detail and dry wit. Keep it under 280 characters. Return only the rewritten bio, nothing else.\n\nBio: ${bio}`,
        },
      ],
    }),
  }).catch(() => null);

  if (!res?.ok) {
    console.error("transform-bio: upstream answered", res?.status ?? "nothing");
    await noteModelAnswer(env.DB, "bio", "failed");
    return Response.json({ error: BIO_FAILED }, { status: 502, headers: CORS });
  }

  const data = await res.json().catch(() => null) as { content?: Array<{ text?: string }> } | null;
  const transformed = data?.content?.[0]?.text?.trim() ?? "";
  // An answer with nothing in it still is one; a reply without content is an error.
  await noteModelAnswer(env.DB, "bio", transformed ? "good" : Array.isArray(data?.content) ? "unclear" : "failed");
  if (!transformed) return Response.json({ error: BIO_FAILED }, { status: 502, headers: CORS });
  return Response.json({ transformed }, { headers: CORS });
};

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { headers: CORS });
