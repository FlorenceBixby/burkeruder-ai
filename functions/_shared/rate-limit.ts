// Per-IP hourly limit on one endpoint, backed by the rate_limits table.
export async function checkRateLimit(db: D1Database, ip: string, endpoint: string, limit: number): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare("SELECT count, window_start FROM rate_limits WHERE ip = ? AND endpoint = ?")
    .bind(ip, endpoint)
    .first<{ count: number; window_start: number }>();

  if (!row || row.window_start < now - 3600) {
    await db.prepare("INSERT OR REPLACE INTO rate_limits (ip, endpoint, count, window_start) VALUES (?, ?, 1, ?)").bind(ip, endpoint, now).run();
    return true;
  }
  if (row.count >= limit) return false;
  await db.prepare("UPDATE rate_limits SET count = count + 1 WHERE ip = ? AND endpoint = ?").bind(ip, endpoint).run();
  return true;
}
