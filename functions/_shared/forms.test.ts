import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { onRequest as subscribe } from "../api/subscribe.ts";
import { onRequest as confirm } from "../api/confirm.ts";
import { onRequest as bottle } from "../api/bottle.ts";
import { onRequest as admin } from "../api/admin.ts";
import { onRequest as log } from "../api/log.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const API = "https://burkeruder.ai/api";
const ADMIN = { Authorization: "Bearer test-admin-token" };

interface Mail { to: string; subject: string; html: string; text: string }

function setup() {
  const { d1, raw } = fakeD1(SCHEMA);
  const mails: Mail[] = [];
  const env = {
    DB: d1, ADMIN_TOKEN: "test-admin-token",
    MAILER: { fetch: async (_url: string, init: { body: string }) => { mails.push(JSON.parse(init.body)); return new Response("{}"); } },
  };
  const get = (handler: unknown, path: string, headers: Record<string, string> = {}) => call(handler, new Request(`${API}/${path}`, { headers }), env);
  const post = (handler: unknown, path: string, body: object, headers: Record<string, string> = {}) =>
    call(handler, new Request(`${API}/${path}`, { method: "POST", headers, body: JSON.stringify(body) }), env);
  const all = (sql: string) => raw.prepare(sql).all().map((r) => ({ ...(r as object) }));
  return { mails, get, post, all };
}

test("newsletter: sign up, confirm from the link once, then stay confirmed", async () => {
  const { mails, get, post, all } = setup();
  const first = await post(subscribe, "subscribe", { name: "Klaus <b>", email: " Klaus@Example.com " });
  assert.equal(first.status, 200);
  const answer = await first.json();
  assert.deepEqual(all("SELECT name, email, confirmed FROM subscribers"), [{ name: "Klaus <b>", email: "klaus@example.com", confirmed: 0 }]);
  assert.equal(mails[0].to, "klaus@example.com");
  assert.ok(mails[0].html.includes("Klaus &lt;b&gt;"));

  const link = /https:\/\/burkeruder\.ai\/api\/(confirm\?token=[\w-]+)/.exec(mails[0].text)![1];
  assert.equal((await get(confirm, link)).headers.get("Location"), "/?dispatch=confirmed");
  assert.deepEqual(all("SELECT confirmed, confirm_token FROM subscribers"), [{ confirmed: 1, confirm_token: null }]);
  assert.equal((await get(confirm, link)).headers.get("Location"), "/?dispatch=token-expired");

  const again = await post(subscribe, "subscribe", { name: "Klaus", email: "klaus@example.com" });
  assert.deepEqual(await again.json(), answer, "the answer is the same for everyone");
  assert.equal(mails.length, 2, "they are sent the link again, so the answer is true");
  assert.equal(all("SELECT confirmed FROM subscribers")[0].confirmed, 1);
});

test("newsletter: signing up again before confirming sends a new link on the same row", async () => {
  const { mails, post, all } = setup();
  await post(subscribe, "subscribe", { name: "A", email: "a@example.com" });
  await post(subscribe, "subscribe", { name: "B", email: "a@example.com" });
  assert.deepEqual(all("SELECT name FROM subscribers"), [{ name: "B" }]);
  assert.notEqual(mails[0].text, mails[1].text);
});

test("newsletter: a name and a real address are required", async () => {
  const { mails, get, post, all } = setup();
  for (const body of [{}, { name: "A" }, { email: "a@example.com" }, { name: "A", email: "nope" }, { name: "A", email: "a b@example.com" }]) {
    assert.equal((await post(subscribe, "subscribe", body)).status, 400);
  }
  assert.equal((await get(subscribe, "subscribe")).status, 405);
  assert.deepEqual([all("SELECT * FROM subscribers").length, mails.length], [0, 0]);
});

test("confirm: a missing or unknown token confirms nobody", async () => {
  const { get, post, all } = setup();
  await post(subscribe, "subscribe", { name: "A", email: "a@example.com" });
  assert.equal((await get(confirm, "confirm")).headers.get("Location"), "/?dispatch=invalid-token");
  assert.equal((await get(confirm, "confirm?token=nope")).headers.get("Location"), "/?dispatch=token-expired");
  assert.equal(all("SELECT confirmed FROM subscribers")[0].confirmed, 0);
});

test("bottle: waits for approval, then everyone can find it", async () => {
  const { get, post } = setup();
  assert.equal((await post(bottle, "bottle", { message: "  a note for whoever finds it  ", author: " Ned " })).status, 200);
  const list = async (path: string, headers = {}) => (await (await get(bottle, path, headers)).json()) as Array<{ id: string; message: string; author: string }>;
  assert.deepEqual(await list("bottle"), []);
  assert.deepEqual(await list("bottle?pending=1"), [], "waiting bottles are for the captain");
  const [waiting] = await list("bottle?pending=1", ADMIN);
  assert.equal(waiting.message, "a note for whoever finds it");
  assert.equal((await post(admin, "admin?section=bottles", { id: waiting.id, action: "approve" }, ADMIN)).status, 200);
  assert.equal((await list("bottle"))[0].author, "Ned");
  assert.equal((await post(admin, "admin?section=bottles", { id: waiting.id, action: "remove", asked: true }, ADMIN)).status, 200);
  assert.deepEqual(await list("bottle"), []);
});

test("bottle: only the captain approves, and messages are 10 to 500 characters", async () => {
  const { post, all } = setup();
  await post(bottle, "bottle", { message: "a note for whoever finds it" });
  const [{ id }] = all("SELECT id FROM bottles") as Array<{ id: string }>;
  assert.equal((await post(admin, "admin?section=bottles", { id, action: "approve" })).status, 401);
  assert.deepEqual(all("SELECT approved, author FROM bottles"), [{ approved: 0, author: null }]);
  for (const message of [undefined, "", "too short", "x".repeat(501)]) assert.equal((await post(bottle, "bottle", { message })).status, 400);
  assert.equal((await post(bottle, "bottle", { message: "x".repeat(500) })).status, 200);
});

test("log: the captain writes, and only published entries show, newest day first", async () => {
  const { get, post } = setup();
  const entry = { day: 1, title: "Day one", body: "Set out.", published: true };
  assert.equal((await post(log, "log", entry)).status, 401);
  assert.equal((await post(log, "log", { ...entry, title: "" }, ADMIN)).status, 400);
  for (const e of [entry, { ...entry, day: 3, title: "Day three" }, { ...entry, day: 2, title: "Draft", published: false }]) {
    assert.equal((await post(log, "log", e, ADMIN)).status, 200);
  }
  const shown = (await (await get(log, "log")).json()) as Array<{ title: string }>;
  assert.deepEqual(shown.map((e) => e.title), ["Day three", "Day one"]);
});
