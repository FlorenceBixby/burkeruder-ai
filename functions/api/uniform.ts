import { CAP_MESSAGE, reserveSpend } from "../_shared/spend.ts";
import { checkRateLimit, requestIp, returnTry } from "../_shared/rate-limit.ts";
import { cleanPhoto } from "../_shared/photo-clean.ts";
import { IMAGE_MIME, MAX_PHOTO_BYTES, MAX_PHOTO_FORM_BYTES, isFalMediaUrl, newPhotoKey, readCapped, sniffImage } from "../_shared/photo.ts";

interface Env {
  FAL_KEY: string;
  DB: D1Database;
  PHOTOS: R2Bucket;
  CAP_FAL_DAILY?: string | number;
  CAP_FAL_MONTHLY?: string | number;
  CAP_ANTHROPIC_DAILY?: string | number;
  CAP_ANTHROPIC_MONTHLY?: string | number;
}

const PROMPT =
  "cinematic portrait wearing a Team Zissou light blue short-sleeve uniform jumpsuit with a Team Zissou chest patch, red wool knit beanie cap, aboard a research vessel, Wes Anderson film aesthetic, 35mm film grain, warm desaturated color palette, centered composition, dramatic side lighting, photorealistic";

const NEGATIVE_PROMPT =
  "deformed, distorted, disfigured, blurry, bad anatomy, wrong hands, extra limbs, missing limbs, watermark, text";

// Each visitor's daily share: a tenth of the day's pictures (DEFAULT_CAPS.fal).
const TRIES_A_DAY = 4;

const UNIFORM_FAILED = "We couldn't make your uniform photo just now. Please try again later, or use your original photo.";

export const onRequestPost: PagesFunction<Env> = async (ctx) => {
  try {
    if (Number(ctx.request.headers.get("Content-Length") ?? 0) > MAX_PHOTO_FORM_BYTES) {
      return Response.json({ error: "Photo must be under 5MB" }, { status: 400 });
    }
    const formData = await ctx.request.formData();
    const file = formData.get("photo") as unknown as File | string | null;
    if (!file || typeof file === "string" || file.size === 0) {
      return Response.json({ error: "No photo provided" }, { status: 400 });
    }
    if (file.size > MAX_PHOTO_BYTES) return Response.json({ error: "Photo must be under 5MB" }, { status: 400 });
    const upload = new Uint8Array(await file.arrayBuffer());
    // Identify the image by its bytes, not by the client's file name or type.
    const inputKind = sniffImage(upload);
    if (!inputKind) return Response.json({ error: "Please upload a JPG, PNG or WebP photo." }, { status: 400 });

    // Reading a photo is work too, so files are counted before it, more generously.
    const ip = requestIp(ctx.request);
    if (!(await checkRateLimit(ctx.env.DB, ip, "uniform-file", 20))) {
      return Response.json({ error: "Too many requests. Try again in an hour." }, { status: 429 });
    }
    // Only the picture leaves here: no place, date or camera.
    const bytes = cleanPhoto(upload, inputKind);
    if (!bytes) return Response.json({ error: "We couldn't read that photo. Please try another one." }, { status: 400 });

    // After the file checks, so a wrong file doesn't use up one of the visitor's tries.
    if (!(await checkRateLimit(ctx.env.DB, ip, "uniform", TRIES_A_DAY, 24 * 3600))) {
      return Response.json({ error: "You've used today's uniform photos. Try again tomorrow, or use your original photo." }, { status: 429 });
    }

    // Hard spend cap (fal.ai): refuse before any paid call is made. Fails closed.
    const spend = await reserveSpend(ctx.env.DB, "fal", ctx.env);
    if (!spend.ok) {
      await returnTry(ctx.env.DB, ip, "uniform");
      return Response.json({ error: CAP_MESSAGE }, { status: 503 });
    }

    const initRes = await fetch("https://rest.alpha.fal.ai/storage/upload/initiate", {
      method: "POST",
      headers: {
        "Authorization": `Key ${ctx.env.FAL_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ file_name: `photo.${inputKind}`, content_type: IMAGE_MIME[inputKind] }),
    });
    if (!initRes.ok) {
      console.error("uniform: upload could not start, status", initRes.status);
      return Response.json({ error: UNIFORM_FAILED }, { status: 502 });
    }
    const { upload_url, file_url } = await initRes.json() as { upload_url: string; file_url: string };

    const putRes = await fetch(upload_url, {
      method: "PUT",
      headers: { "Content-Type": IMAGE_MIME[inputKind] },
      body: bytes,
    });
    if (!putRes.ok) {
      console.error("uniform: upload failed, status", putRes.status);
      return Response.json({ error: UNIFORM_FAILED }, { status: 502 });
    }

    const falRes = await fetch("https://fal.run/fal-ai/pulid", {
      method: "POST",
      headers: {
        "Authorization": `Key ${ctx.env.FAL_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: PROMPT,
        negative_prompt: NEGATIVE_PROMPT,
        reference_images: [{ image_url: file_url }],
        num_images: 1,
        image_size: "portrait_4_3",
        num_inference_steps: 28,
        guidance_scale: 7,
      }),
    });

    if (!falRes.ok) {
      console.error("uniform: generation failed, status", falRes.status);
      return Response.json({ error: UNIFORM_FAILED }, { status: 502 });
    }

    const result = await falRes.json() as { images: { url: string }[] };
    const imageUrl = result.images?.[0]?.url;
    if (!imageUrl) return Response.json({ error: UNIFORM_FAILED }, { status: 502 });

    // Copy the result into OUR bucket and hand back our own path. The crew endpoint only
    // accepts references to objects that exist here, so no external URL is ever stored or rendered.
    if (!isFalMediaUrl(imageUrl)) {
      console.error("uniform: unexpected image host from fal");
      return Response.json({ error: "We couldn't save your uniform photo. Please use your original photo instead." }, { status: 502 });
    }
    // No redirects (a fal host must not bounce us elsewhere) and a hard cap on bytes read.
    const imgRes = await fetch(imageUrl, { redirect: "error" });
    if (!imgRes.ok || !imgRes.body) return Response.json({ error: "We couldn't save your uniform photo. Please try again." }, { status: 502 });
    const outBytes = await readCapped(imgRes.body, MAX_PHOTO_BYTES * 2);
    if (!outBytes) return Response.json({ error: "Generated image was too large. Please try again." }, { status: 502 });
    const kind = sniffImage(outBytes);
    if (!kind) return Response.json({ error: "We couldn't save your uniform photo. Please try again." }, { status: 502 });
    const key = newPhotoKey(kind);
    await ctx.env.PHOTOS.put(key, outBytes, { httpMetadata: { contentType: IMAGE_MIME[kind] } });

    return Response.json({ imageUrl: `/api/photos/${key.slice("crew/".length)}` });
  } catch (err) {
    console.error("uniform: unexpected failure", err instanceof Error ? err.name : "unknown");
    return Response.json({ error: UNIFORM_FAILED }, { status: 500 });
  }
};
