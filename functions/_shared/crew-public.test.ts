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
