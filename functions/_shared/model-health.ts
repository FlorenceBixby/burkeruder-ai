// When each model last answered well, last answered unclearly and last failed (no answer, or an
// error), shown on the admin page, so that a model that stops working gets noticed. One
// rate_limits row for each, with the time in window_start:
// "model" is never a visitor's address, and no limit uses these endpoint names.

export type ModelTool = "bio" | "photo-check";
export type ModelOutcome = "good" | "unclear" | "failed";
const TOOLS: ModelTool[] = ["bio", "photo-check"];

export async function noteModelAnswer(db: D1Database, tool: ModelTool, outcome: ModelOutcome): Promise<void> {
  try {
    await db
      .prepare("INSERT INTO rate_limits (ip, endpoint, count, window_start) VALUES ('model', ?, 1, ?) ON CONFLICT(ip, endpoint) DO UPDATE SET window_start = excluded.window_start")
      .bind(`${tool}:${outcome}`, Date.now())
      .run();
  } catch {
    // The note never gets in the way of the tool itself.
  }
}

export async function modelHealth(db: D1Database) {
  const { results } = await db.prepare("SELECT endpoint, window_start FROM rate_limits WHERE ip = 'model'").all<{ endpoint: string; window_start: number }>();
  const at = (endpoint: string) => results.find((r) => r.endpoint === endpoint)?.window_start ?? null;
  return TOOLS.map((tool) => ({ tool, good: at(`${tool}:good`), unclear: at(`${tool}:unclear`), failed: at(`${tool}:failed`) }));
}
