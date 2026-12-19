import { viewAction, performAction } from "../_shared/crew-action-core";

interface Env {
  DB: D1Database;
}

const SITE_ORIGIN = "https://burkeruder.ai";

// GET only displays a confirmation page. Nothing changes until the button POSTs.
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const t = new URL(request.url).searchParams.get("t");
  return viewAction(env.DB, t);
};

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  // Browsers always send Origin on cross-site form posts; refuse anything not from this site.
  const origin = request.headers.get("Origin");
  if (origin && origin !== SITE_ORIGIN) {
    return new Response("Forbidden", { status: 403 });
  }
  const t = new URL(request.url).searchParams.get("t");
  return performAction(env.DB, t);
};
