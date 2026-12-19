import { test } from "node:test";
import assert from "node:assert/strict";
import { PUBLIC_CREW_FIELDS, PUBLIC_CREW_SELECT, toPublicCrew } from "./crew-public.ts";

const PRIVATE = ["email", "approved"];

test("public field list never includes private columns", () => {
  for (const f of PRIVATE) assert.ok(!(PUBLIC_CREW_FIELDS as readonly string[]).includes(f), f);
});

test("public SELECT never names a private column", () => {
  for (const f of PRIVATE) assert.ok(!new RegExp(`\\b${f}\\b`).test(PUBLIC_CREW_SELECT), f);
});

test("toPublicCrew strips email and unknown fields even if the row has them", () => {
  const row = {
    id: "a", name: "N", role: "r", email: "x@example.com", approved: 1,
    secret_future_column: "nope", position: 3, bio: "hi",
  };
  const out = toPublicCrew(row);
  assert.deepEqual(Object.keys(out).sort(), ["bio", "id", "name", "position", "role"]);
  assert.ok(!("email" in out));
  assert.ok(!Object.values(out).includes(row.email));
});

// Guard the handler itself: the public GET branch must query via the whitelist
// and must never mention `email`.
import { readFileSync } from "node:fs";

test("crew.ts public GET branch uses the whitelist and never names email", () => {
  const src = readFileSync(new URL("../api/crew.ts", import.meta.url), "utf8");
  const start = src.indexOf('request.method === "GET"');
  const end = src.indexOf('request.method === "POST"');
  assert.ok(start > 0 && end > start, "could not locate GET branch");
  const getBranch = src.slice(start, end);
  assert.ok(getBranch.includes("PUBLIC_CREW_SELECT"));
  assert.ok(getBranch.includes("toPublicCrew"));
  assert.ok(!/\bemail\b/i.test(getBranch));
});
