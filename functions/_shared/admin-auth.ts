// The admin token is accepted ONLY in the Authorization header, never in the URL
// (query strings end up in logs, browser history and referrers).

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

export async function isAdminRequest(request: Request, adminToken: string | undefined): Promise<boolean> {
  if (!adminToken) return false; // fail closed when the secret is missing
  const match = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "");
  if (!match) return false;
  // Compare fixed-length digests so timing does not reveal how much of the token matched.
  const [a, b] = await Promise.all([digest(match[1]), digest(adminToken)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
