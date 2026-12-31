import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { onRequest as subscribe } from "../api/subscribe.ts";
import { onRequest as confirm } from "../api/confirm.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const FAILED = { error: "That didn't go through. Check the address or try again later." };
const SENT = { success: true, message: "Check your inbox to confirm your berth." };

function setup(answer: () => Response | Promise<Response>) {
  const { d1, raw } = fakeD1(SCHEMA);
  raw.exec("INSERT INTO subscribers (id, name, email, confirmed) VALUES ('s', 'Klaus', 'klaus@example.test', 1)");
  const mails: { to: string; toName: string; kind: string; text: string }[] = [];
  const env = { DB: d1, MAILER: { fetch: async (_url: string, init: { body: string }) => { mails.push(JSON.parse(init.body)); return answer(); } } };
  const signUp = async (email: string, name = "Ned") => {
    const res = await call(subscribe, new Request("https://burkeruder.ai/api/subscribe", { method: "POST", body: JSON.stringify({ name, email }) }), env);
    return { status: res.status, body: await res.json() };
  };
  const follow = async (mail: { text: string }) => {
    const link = /https:\/\/burkeruder\.ai\/api\/confirm\?token=[\w-]+/.exec(mail.text)![0];
    return (await call(confirm, new Request(link), env)).headers.get("Location");
  };
  const row = (email: string) => ({ ...raw.prepare("SELECT confirmed, confirm_token FROM subscribers WHERE email = ?").get(email) as { confirmed: number; confirm_token: string | null } });
  return { signUp, mails, raw, follow, row };
}

test("a sign-up says to check the inbox only when a mail went out", async () => {
  for (const answer of [() => new Response("{}", { status: 429 }), () => new Response("no", { status: 500 }), () => { throw new TypeError("no mailer"); }]) {
    const { signUp } = setup(answer);
    assert.deepEqual(await signUp("new@example.test"), { status: 503, body: FAILED });
  }
  assert.deepEqual(await setup(() => new Response("{}")).signUp("new@example.test"), { status: 200, body: SENT });
});

test("the answer is the same whether or not the address is already subscribed", async () => {
  for (const status of [200, 429, 500]) {
    const { signUp, mails } = setup(() => new Response("{}", { status }));
    assert.deepEqual(await signUp("klaus@example.test"), await signUp("new@example.test"), String(status));
    assert.deepEqual(mails.map((m) => [m.to, m.kind]), [["klaus@example.test", "signup"], ["new@example.test", "signup"]]);
  }
});

test("a subscriber stays subscribed, under the name already given", async () => {
  const { signUp, mails, raw } = setup(() => new Response("{}"));
  await signUp("klaus@example.test", "Somebody Else");
  assert.equal(mails[0].toName, "Klaus");
  assert.ok(!mails[0].text.includes("Somebody Else"));
  assert.deepEqual({ ...raw.prepare("SELECT name, confirmed FROM subscribers WHERE id = 's'").get() as object }, { name: "Klaus", confirmed: 1 });
});

test("a refused sign-up leaves the link already mailed working, and a used one stays used", async () => {
  let room = 3;
  const { signUp, mails, follow, row } = setup(() => new Response("{}", { status: room-- > 0 ? 200 : 429 }));
  for (let i = 0; i < 3; i++) assert.equal((await signUp("new@example.test")).status, 200);
  assert.equal((await signUp("new@example.test")).status, 503);
  assert.equal(await follow(mails[2]), "/?dispatch=confirmed");
  assert.deepEqual(row("new@example.test"), { confirmed: 1, confirm_token: null });
  assert.equal(await follow(mails[2]), "/?dispatch=token-expired");
  assert.deepEqual(row("new@example.test"), { confirmed: 1, confirm_token: null });

  room = 1;
  assert.equal((await signUp("new@example.test")).status, 200);
  assert.equal(row("new@example.test").confirmed, 1, "still subscribed");
  assert.ok(!mails[4].text.includes(mails[2].text.match(/token=[\w-]+/)![0]), "the used link isn't sent again");
  assert.equal(await follow(mails[2]), "/?dispatch=token-expired");
});

test("a removed sign-up's link does not come back", async () => {
  const { signUp, mails, raw, follow } = setup(() => new Response("{}"));
  await signUp("new@example.test");
  raw.exec("DELETE FROM subscribers WHERE email = 'new@example.test'");
  await signUp("new@example.test");
  assert.equal(await follow(mails[0]), "/?dispatch=token-expired");
  assert.equal(await follow(mails[1]), "/?dispatch=confirmed");
});
