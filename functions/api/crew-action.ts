import { viewAction, postAction } from "../_shared/crew-action-core.ts";

interface Env {
  DB: D1Database;
  PHOTOS: R2Bucket;
}

// GET only displays a confirmation page. Nothing changes until the button POSTs.
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  return viewAction(env.DB, new URL(request.url).searchParams.get("t"), undefined, env.PHOTOS);
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  return postAction(env.DB, request);
};
