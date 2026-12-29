// Limits per visitor, hourly unless said otherwise, backed by the rate_limits table.

const WINDOW_SECONDS = 3600;

function v6Groups(ip: string): number[] | null {
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string) => (s === "" ? [] : s.split(":"));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const gap = 8 - head.length - tail.length;
  if (halves.length === 2 ? gap < 1 : gap !== 0) return null;
  const parts = [...head, ...Array<string>(gap).fill("0"), ...tail];
  if (!parts.every((p) => /^[0-9a-f]{1,4}$/i.test(p))) return null;
  return parts.map((p) => parseInt(p, 16));
}

// Which visitor an address counts as. An IPv6 connection owns a whole /64 network, so it
// is counted by network ("2001:db8:0:1::/64"); IPv4 is counted by address.
export function visitorKey(ip: string | null | undefined): string {
  const value = (ip ?? "").trim().toLowerCase().split("%")[0];
  if (!value) return "unknown";
  if (!value.includes(":")) return value;
  const mapped = /^(?:0*:)*:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (mapped) return mapped[1];
  const groups = v6Groups(value);
  if (!groups) return value.slice(0, 64);
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}

// Takes one of the visitor's `limit` tries for this hour (or other window). One atomic statement, so
// requests sent at the same moment can't share a try. False means none are left.
export async function checkRateLimit(db: D1Database, ip: string, endpoint: string, limit: number, windowSeconds = WINDOW_SECONDS): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const expired = now - windowSeconds;
  const res = await db
    .prepare(
      `INSERT INTO rate_limits (ip, endpoint, count, window_start) VALUES (?, ?, 1, ?)
       ON CONFLICT(ip, endpoint) DO UPDATE SET
         count = CASE WHEN window_start < ? THEN 1 ELSE count + 1 END,
         window_start = CASE WHEN window_start < ? THEN excluded.window_start ELSE window_start END
       WHERE window_start < ? OR count < ?`
    )
    .bind(visitorKey(ip), endpoint, now, expired, expired, expired, limit)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// Hands back a try that turned out not to count, such as a correct sign-in.
export async function returnTry(db: D1Database, ip: string, endpoint: string): Promise<void> {
  await db
    .prepare("UPDATE rate_limits SET count = MAX(count - 1, 0) WHERE ip = ? AND endpoint = ?")
    .bind(visitorKey(ip), endpoint)
    .run();
}

export function requestIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}
