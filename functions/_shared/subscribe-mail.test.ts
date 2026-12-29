import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { onRequest as subscribe } from "../api/subscribe.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const FAILED = { error: "That didn't go through. Please try again tomorrow." };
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
  return { signUp, mails, raw };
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
