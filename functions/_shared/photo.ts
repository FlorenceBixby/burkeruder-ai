// Everything about which photos we are willing to store, reference and serve.
// Rule: crew photos live in OUR R2 bucket. Clients can never make us store or render
// an arbitrary third-party URL.

export const SITE_ORIGIN = "https://burkeruder.ai";
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
// A whole form carrying one photo and its text fields.
export const MAX_PHOTO_FORM_BYTES = MAX_PHOTO_BYTES + 256 * 1024;

export type ImageKind = "png" | "jpg" | "webp";
export const IMAGE_MIME: Record<ImageKind, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

// Identify an image by its magic bytes, never by the client-supplied name or type.
export function sniffImage(b: Uint8Array): ImageKind | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 // WEBP
  ) return "webp";
  return null;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// Keys we create from now on: strict.
const NEW_KEY = new RegExp(`^crew/${UUID}\\.(png|jpg|webp)$`);
// Keys that may already exist in the bucket (extension came from the uploaded file name): tolerant.
const EXISTING_KEY = new RegExp(`^crew/${UUID}\\.[a-z0-9]{2,5}$`);

export function newPhotoKey(kind: ImageKind): string {
  return `crew/${crypto.randomUUID()}.${kind}`;
}

// Turn a client-supplied reference into one of OUR R2 keys, or null.
// Accepts "/api/photos/<uuid>.<ext>" or "https://burkeruder.ai/api/photos/<uuid>.<ext>" only.
export function ownPhotoKey(ref: unknown, origin: string = SITE_ORIGIN): string | null {
  if (typeof ref !== "string") return null;
  let path = ref.trim();
  if (path.startsWith(`${origin}/`)) path = path.slice(origin.length);
  if (!path.startsWith("/api/photos/")) return null;
  const key = `crew/${path.slice("/api/photos/".length)}`;
  return NEW_KEY.test(key) ? key : null;
}

// fal.ai media hosts, used only to validate the URL fal itself returned to our server.
export function isFalMediaUrl(value: string): boolean {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
    const h = u.hostname.toLowerCase();
    if (h === "fal.media" || h.endsWith(".fal.media")) return true;
    return h === "storage.googleapis.com" && u.pathname.startsWith("/falserverless/");
  } catch {
    return false;
  }
}

// What the PUBLIC API may return as a photo reference: our own keys (old or new format),
// or a fal.ai media URL for any legacy row. Anything else is dropped.
export function publicPhotoKey(key: unknown): string | null {
  if (typeof key !== "string" || !key) return null;
  if (EXISTING_KEY.test(key)) return key;
  return isFalMediaUrl(key) ? key : null;
}

// Safe Content-Type for serving: only the image types we create, otherwise a download type.
export function servingContentType(stored: string | undefined): string {
  const t = (stored || "").toLowerCase().split(";")[0].trim();
  return t === "image/png" || t === "image/jpeg" || t === "image/webp" || t === "image/gif" ? t : "application/octet-stream";
}

export function isServableKey(key: string): boolean {
  return EXISTING_KEY.test(key);
}

// Read a response body but give up (null) as soon as it exceeds maxBytes, so a hostile
// or broken upstream can't make us buffer an unbounded amount of memory.
export async function readCapped(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}
