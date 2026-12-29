import { isServableKey, servingContentType } from "../../_shared/photo.ts";

interface Env {
  PHOTOS: R2Bucket;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const path = (context.params.path as string[]).join("/");
  const key = `crew/${path}`;
  // Only keys of the form crew/<uuid>.<ext> are ever served.
  if (!isServableKey(key)) return new Response("Not found", { status: 404 });
  const object = await context.env.PHOTOS.get(key);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(object.body, {
    headers: {
      "Content-Type": servingContentType(object.httpMetadata?.contentType),
      "Cache-Control": "public, max-age=31536000, immutable",
      // Even if something unexpected were stored, the browser must not run it as a page.
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      "Content-Disposition": "inline",
    },
  });
};
