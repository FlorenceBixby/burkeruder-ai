import { isAdminRequest } from "./admin-auth.ts";
import { checkRateLimit, requestIp, returnTry } from "./rate-limit.ts";

export const ADMIN_TRIES_PER_HOUR = 10;

export type AdminCheck = "ok" | "no" | "wait";

// Checks the admin token. Wrong tokens count toward one hourly limit shared by every
// endpoint that accepts it; a correct token gives its try back. A request that carries no
// token isn't a sign-in and isn't counted. If the counter can't be used, nobody is let in.
export async function checkAdmin(request: Request, env: { DB: D1Database; ADMIN_TOKEN?: string }): Promise<AdminCheck> {
  if (!env.ADMIN_TOKEN || !request.headers.get("Authorization")) return "no";
  const ip = requestIp(request);
  try {
    if (!(await checkRateLimit(env.DB, ip, "admin-sign-in", ADMIN_TRIES_PER_HOUR))) return "wait";
  } catch {
    return "wait";
  }
  if (!(await isAdminRequest(request, env.ADMIN_TOKEN))) return "no";
  await returnTry(env.DB, ip, "admin-sign-in").catch(() => {});
  return "ok";
}

export const ADMIN_WAIT_MESSAGE = "Too many sign-in tries. Try again in an hour.";
