import { viewAction, postAction } from "../_shared/crew-action-core.ts";

interface Env {
  DB: D1Database;
}

// GET only displays a confirmation page. Nothing changes until the button POSTs.
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  return viewAction(env.DB, new URL(request.url).searchParams.get("t"));
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  return postAction(env.DB, request);
};
