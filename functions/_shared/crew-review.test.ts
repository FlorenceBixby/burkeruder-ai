import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { onRequest as crew } from "../api/crew.ts";
import { onRequest as admin } from "../api/admin.ts";
import { onRequestPost as uniform } from "../api/uniform.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const API = "https://burkeruder.ai/api";
const seg = (marker: number, body: string) => Buffer.concat([Buffer.from([0xff, marker, 0, body.length + 2]), Buffer.from(body, "latin1")]);
const PICTURE = Buffer.concat([seg(0xdb, "tables"), seg(0xda, "scan"), Buffer.from([1, 2, 3]), Buffer.from([0xff, 0xd9])]);
const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe1, "Exif\0\0GPS 30.2672N"), PICTURE]);
const CLEAN = Buffer.concat([Buffer.from([0xff, 0xd8]), PICTURE]);

function setup() {
  const { d1 } = fakeD1(SCHEMA);
  const stored: Uint8Array[] = [], sent: string[] = [], mails: Array<{ text: string; html: string }> = [];
  const env = {
    DB: d1, ADMIN_TOKEN: "test-admin-token", FAL_KEY: "test",
    PHOTOS: { put: async (_k: string, body: Uint8Array) => { stored.push(body); }, head: async () => null },
    AI: { run: async (_m: string, input: { image: string }) => { sent.push(input.image); return { result: { answer: "no" } }; } },
    MAILER: { fetch: async (_u: string, init: { body: string }) => { mails.push(JSON.parse(init.body)); return new Response("{}"); } },
  };
  const apply = (fields: Record<string, string>, photo?: Uint8Array) => {
    const form = new FormData();
    for (const [k, v] of Object.entries({ name: "Ned", role: "first-mate", ...fields })) form.set(k, v);
    if (photo) form.set("photo", new File([new Uint8Array(photo)], "me.jpg"));
    return call(crew, new Request(`${API}/crew`, { method: "POST", body: form }), env);
  };
  return { env, stored, sent, mails, apply };
}

test("an uploaded photo is stored, and checked, without where it was taken", async () => {
  const s = setup();
  assert.equal((await s.apply({}, PHOTO)).status, 200);
  assert.deepEqual(Buffer.from(s.stored[0]), CLEAN);
  assert.equal(s.sent[0], `data:image/jpeg;base64,${CLEAN.toString("base64")}`);
});

test("a file that only starts like a photo is refused before it costs a check", async () => {
  const s = setup();
  const res = await s.apply({}, PHOTO.subarray(0, 12));
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as { error: string }).error, /couldn't read that photo/i);
  assert.deepEqual([s.stored.length, s.sent.length], [0, 0]);
});

test("a photo for a uniform leaves here without where it was taken", async (t) => {
  const s = setup();
  const uploads: Buffer[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: { method: string; body: Uint8Array }) => {
    if (init.method === "PUT") { uploads.push(Buffer.from(init.body)); return new Response("", { status: 500 }); }
    return Response.json({ upload_url: "https://upload.example/", file_url: "https://fal.media/x" });
  });
  t.mock.method(console, "error", () => {});
  const form = new FormData();
  form.set("photo", new File([PHOTO], "me.jpg"));
  await call(uniform, new Request(`${API}/uniform`, { method: "POST", body: form }), s.env);
  assert.deepEqual(uploads, [CLEAN]);
});

test("the captain is given every link, and the email says where each one goes", async () => {
  const s = setup();
  const links = { site_url: "https://example.com/me", twitter: "@ned", github: "ned-g", linkedin: "https://evil.example/in/ned", discord: "42", instagram: "ned.i" };
  await s.apply(links);
  const [one] = (await (await call(admin, new Request(`${API}/admin?section=crew`, { headers: { Authorization: "Bearer test-admin-token" } }), s.env)).json()) as Array<Record<string, string>>;
  for (const [k, v] of Object.entries(links)) assert.equal(one[k], v, k);
  for (const body of [s.mails[0].text, s.mails[0].html]) {
    for (const said of ["https://example.com/me", "https://github.com/ned-g", "https://discord.com/users/42", "https://instagram.com/ned.i", "https://x.com/ned", "https://evil.example/in/ned"]) assert.ok(body.includes(said), said);
    assert.match(body, /LinkedIn: https:\/\/evil\.example\/in\/ned \(not a link on the crew page\)/);
  }
  assert.equal(s.mails[0].html.match(/<a /g)!.length, 2, "only approve and reject are links");
});

test("the crew role is held to the same language as the name", async () => {
  assert.equal((await setup().apply({ role: "crap sailor" })).status, 400);
});
