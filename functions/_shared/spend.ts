// Hard spend caps for the paid upstream APIs (fal.ai, Anthropic, Workers AI). Every paid call must first reserve a
// slot here; if the cap is reached (or the counter itself fails) the call is refused
// BEFORE any money is spent. Counts are calls, not dollars: dollars = calls x unit price.

export type Service = "fal" | "anthropic" | "ai";

export interface Cap {
  daily: number;
  monthly: number;
}

// Defaults chosen so the worst case stays small even at a generous per-call price:
//   (the per-call prices below are ASSUMPTIONS; check fal/Anthropic billing and adjust)
//   fal PuLID  <= ~$0.10/call  -> 40/day, 400/month  => <= ~$40/month
//   Haiku bio  <= ~$0.002/call -> 300/day, 3000/month => <= ~$6/month
// Override with Pages env vars CAP_FAL_DAILY, CAP_FAL_MONTHLY, CAP_ANTHROPIC_DAILY, CAP_ANTHROPIC_MONTHLY,
// CAP_AI_DAILY, CAP_AI_MONTHLY.
export const DEFAULT_CAPS: Record<Service, Cap> = {
  fal: { daily: 40, monthly: 400 },
  anthropic: { daily: 300, monthly: 3000 },
  ai: { daily: 100, monthly: 1000 }, // Workers AI photo safety check (crew.ts)
};

export const ALERT_FRACTION = 0.8;

export function capsFor(service: Service, env: object = {}): Cap {
  const key = service.toUpperCase();
  const pick = (suffix: "DAILY" | "MONTHLY", fallback: number) => {
    const n = Number((env as Record<string, unknown>)[`CAP_${key}_${suffix}`]);
    // Ignore junk, zero, and anything above 10x the default (a typo must not disable the cap).
    return Number.isInteger(n) && n > 0 && n <= fallback * 10 ? n : fallback;
  };
  return { daily: pick("DAILY", DEFAULT_CAPS[service].daily), monthly: pick("MONTHLY", DEFAULT_CAPS[service].monthly) };
}

export const dayKey = (now: Date) => `d:${now.toISOString().slice(0, 10)}`;
export const monthKey = (now: Date) => `m:${now.toISOString().slice(0, 7)}`;

async function reserveOne(db: D1Database, service: Service, period: string, limit: number): Promise<boolean> {
  // One atomic statement: insert at 1, or bump only while still under the limit.
  const res = await db
    .prepare(
      "INSERT INTO spend_counters (service, period, count) VALUES (?, ?, 1) ON CONFLICT(service, period) DO UPDATE SET count = count + 1 WHERE count < ?"
    )
    .bind(service, period, limit)
    .run();
  return (res.meta?.changes ?? 0) === 1;
}

async function release(db: D1Database, service: Service, period: string): Promise<void> {
  await db
    .prepare("UPDATE spend_counters SET count = MAX(count - 1, 0) WHERE service = ? AND period = ?")
    .bind(service, period)
    .run()
    .catch(() => {});
}

export type Reservation = { ok: true } | { ok: false; reason: "daily" | "monthly" | "error" };

// Fails closed: any database problem counts as "not allowed".
export async function reserveSpend(
  db: D1Database,
  service: Service,
  env: object = {},
  now: Date = new Date()
): Promise<Reservation> {
  const cap = capsFor(service, env);
  const day = dayKey(now);
  const month = monthKey(now);
  try {
    if (!(await reserveOne(db, service, day, cap.daily))) return { ok: false, reason: "daily" };
    if (!(await reserveOne(db, service, month, cap.monthly))) {
      await release(db, service, day);
      return { ok: false, reason: "monthly" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "error" };
  }
}

export const CAP_MESSAGE = "The captain's budget for this is spent for now. Please try again tomorrow.";

export interface UsageRow {
  service: Service;
  period: string;
  count: number;
}

export interface SpendAlert {
  service: Service;
  window: "day" | "month";
  used: number;
  cap: number;
  level: "warn" | "full";
}

// Which counters are at or above 80% of their cap right now (pure).
export function evaluateSpend(rows: UsageRow[], env: object = {}, now: Date = new Date()): SpendAlert[] {
  const out: SpendAlert[] = [];
  for (const service of Object.keys(DEFAULT_CAPS) as Service[]) {
    const cap = capsFor(service, env);
    for (const [window, key, limit] of [
      ["day", dayKey(now), cap.daily],
      ["month", monthKey(now), cap.monthly],
    ] as const) {
      const used = rows.find((r) => r.service === service && r.period === key)?.count ?? 0;
      if (used >= limit) out.push({ service, window, used, cap: limit, level: "full" });
      else if (used >= limit * ALERT_FRACTION) out.push({ service, window, used, cap: limit, level: "warn" });
    }
  }
  return out;
}

// For the console: each service's calls today and this month, against its caps.
export async function spendToday(db: D1Database, env: object = {}, now: Date = new Date()) {
  const day = dayKey(now);
  const month = monthKey(now);
  const { results } = await db.prepare("SELECT service, period, count FROM spend_counters WHERE period IN (?, ?)").bind(day, month).all<UsageRow>();
  const alerts = evaluateSpend(results, env, now);
  return (Object.keys(DEFAULT_CAPS) as Service[]).map((service) => {
    const used = (period: string) => results.find((r) => r.service === service && r.period === period)?.count ?? 0;
    const level = (window: SpendAlert["window"]) => alerts.find((a) => a.service === service && a.window === window)?.level ?? null;
    const cap = capsFor(service, env);
    return {
      service,
      day: used(day),
      dayCap: cap.daily,
      dayLevel: level("day"),
      month: used(month),
      monthCap: cap.monthly,
      monthLevel: level("month"),
    };
  });
}
