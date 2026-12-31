import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { onRequest as crew } from "../api/crew.ts";
import { onRequest as admin } from "../api/admin.ts";
import { onRequestGet as actionPage } from "../api/crew-action.ts";
import { checkPhoto } from "./photo-check.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const API = "https://burkeruder.ai/api";
const ADMIN = { Authorization: "Bearer test-admin-token" };
// One real pixel.
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
// What the model really sends back (asked on 2026-12-29 with drawn shapes).
const says = (answer: unknown) => ({ result: { answer, caption: null, finish_reason: "stop", metrics: { input_tokens: 751 }, objects: null, points: null, reasoning: null }, usage: { neurons: 20.6 } });

interface Stored { customMetadata?: Record<string, string>; httpMetadata?: { contentType?: string } }

function setup(run: (model: string, input: Record<string, unknown>) => unknown) {
  const { d1, raw } = fakeD1(SCHEMA);
  const photos = new Map<string, Stored>();
  const mails: Array<{ text: string; html: string; kind?: string }> = [];
  const asked: Array<{ model: string; input: Record<string, unknown> }> = [];
  const env = {
    DB: d1, ADMIN_TOKEN: "test-admin-token",
    PHOTOS: {
      put: async (key: string, _body: unknown, opts: Stored) => { photos.set(key, opts); },
      head: async (key: string) => photos.get(key) ?? null,
    },
    AI: { run: async (model: string, input: Record<string, unknown>) => { asked.push({ model, input }); return run(model, input); } },
    MAILER: { fetch: async (_u: string, init: { body: string }) => { mails.push(JSON.parse(init.body)); return new Response("{}"); } },
  };
  const apply = (extra: Record<string, string> = {}) => {
    const form = new FormData();
    form.set("name", "Ned");
    form.set("role", "first-mate");
    if (!extra.uniform_url) form.set("photo", new File([PNG], "me.png", { type: "image/png" }));
    for (const [k, v] of Object.entries(extra)) form.set(k, v);
    return call(crew, new Request(`${API}/crew`, { method: "POST", body: form }), env);
  };
  const waiting = async () => (await (await call(admin, new Request(`${API}/admin?section=crew`, { headers: ADMIN }), env)).json()) as Array<{ photo_key: string; photo_checked: boolean }>;
  const listed = async () => (await (await call(crew, new Request(`${API}/crew`), env)).json()) as unknown[];
  const approvePage = async () => {
    const { token } = raw.prepare("SELECT token FROM action_tokens WHERE action = 'approve'").get() as { token: string };
    return (await call(actionPage, new Request(`${API}/crew-action?t=${token}`), env)).text();
  };
  return { env, photos, mails, asked, apply, waiting, listed, approvePage };
}

const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const { error } = console;
  console.error = () => {};
  try { return await fn(); } finally { console.error = error; }
};

test("a clear no from the model marks the photo as checked, and it still waits for the captain", async () => {
  for (const answer of ["no", "No.", " NO\n", "**no**", "“No”"]) {
    const s = setup(() => says(answer));
    assert.equal((await s.apply()).status, 200);
    assert.equal((await s.waiting())[0].photo_checked, true, JSON.stringify(answer));
    assert.deepEqual(await s.listed(), []);
    assert.ok(!/not checked/i.test(s.mails[0].text + s.mails[0].html + (await s.approvePage())));
  }
});

test("a yes turns the photo away, and nothing is stored", async () => {
  for (const answer of ["yes", "Yes.", "Yes, it"]) {
    const s = setup(() => says(answer));
    assert.equal((await s.apply()).status, 400, answer);
    assert.equal(s.photos.size, 0);
    assert.deepEqual(await s.waiting(), []);
  }
});

const UNCLEAR: Record<string, () => unknown> = {
  "an error, such as a retired model": () => { throw new Error("5028: the model was deprecated"); },
  "nothing": () => undefined,
  "an empty object": () => ({}),
  "an empty answer": () => says(""),
  "no text": () => says(null),
  "a number": () => says(0),
  "another answer": () => says("I can't tell"),
  "half an answer": () => says("no, but there"),
  "no, then another alphabet": () => says("no да"),
  "no, then yes in Chinese": () => says("no 是的，有"),
  "another alphabet first": () => says("да no"),
  "no with a number": () => says("no 1"),
  "no with an accent": () => says("no\u0301"),
  "a word that starts like no": () => says("not sure"),
  "a stream": () => new ReadableStream(),
  "another shape": () => ({ description: "no" }),
};

test("when the check gives no clear answer the photo waits, marked as not checked", async () => {
  for (const [name, run] of Object.entries(UNCLEAR)) {
    const s = setup(run);
    const res = await quiet(() => s.apply());
    assert.equal(res.status, 200, name);
    const [one] = await s.waiting();
    assert.equal(one.photo_checked, false, name);
    assert.deepEqual(await s.listed(), [], name);
    assert.match(s.mails[0].text, /photo was not checked/i, name);
    assert.match(s.mails[0].html, /photo was not checked/i, name);
    assert.match(await s.approvePage(), /photo was not checked/i, name);
  }
});

test("a check that never answers is given up on, and the photo waits", { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let started = () => {};
  const asking = new Promise<void>((r) => { started = r; });
  const s = setup(() => { started(); return new Promise(() => {}); });
  const res = quiet(() => s.apply());
  await asking;
  t.mock.timers.tick(20_000);
  assert.equal((await res).status, 200);
  assert.equal((await s.waiting())[0].photo_checked, false);
});

test("a photo with no note from the check is shown as not checked", async () => {
  const s = setup(() => says("no"));
  const id = crypto.randomUUID();
  s.photos.set(`crew/${id}.png`, { httpMetadata: { contentType: "image/png" } });
  assert.equal((await s.apply({ uniform_url: `/api/photos/${id}.png` })).status, 200);
  assert.equal(s.asked.length, 0);
  assert.equal((await s.waiting())[0].photo_checked, false);
  assert.match(s.mails[0].text, /photo was not checked/i);
});

test("the model is sent the photo itself and asked once, for one plain answer", async () => {
  const s = setup(() => says("no"));
  await s.apply();
  assert.equal(s.asked.length, 1);
  const { model, input } = s.asked[0];
  assert.equal(model, "@cf/moondream/moondream3.1-9B-A2B");
  assert.equal(input.image, `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`);
  assert.equal(input.stream, false);
  assert.match(String(input.question), /yes.*no/);
});

test("a listener that throws leaves every verdict as it is", async () => {
  const listener = () => { throw new Error("the listener broke"); };
  for (const [reply, verdict] of [
    [says("no"), "passed"],
    [says("yes"), "refused"],
    [says("hard to say"), "unknown"],
    [{ error: "no answer field" }, "unknown"],
  ] as const) {
    const ai = { run: async () => reply } as unknown as Ai;
    assert.equal(await quiet(() => checkPhoto(ai, PNG, "png", listener)), verdict, JSON.stringify(reply));
  }
});

test("the captain's note says what kind of mail it is, and a note that isn't sent is logged", async (t) => {
  const s = setup(() => says("no"));
  const logged: string[] = [];
  t.mock.method(console, "error", (line: unknown) => { logged.push(String(line)); });
  assert.equal((await s.apply()).status, 200);
  assert.equal(s.mails[0].kind, "crew-note");
  assert.deepEqual(logged, []);
  s.env.MAILER.fetch = async () => new Response("{}", { status: 429 });
  assert.equal((await s.apply()).status, 200, "the application is kept either way");
  assert.deepEqual(logged, ["A crew note was not sent (429)."]);
});
