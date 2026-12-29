import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { performAction, viewAction } from "./crew-action-core.ts";
import { onRequest as admin } from "../api/admin.ts";
import { onRequest as bottle } from "../api/bottle.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const AUTH = { Authorization: "Bearer test-admin-token" };
const NOW = 1_800_000_000;

function setup() {
  const { d1, raw } = fakeD1(SCHEMA);
  raw.exec(`
    INSERT INTO crew (id, name, role, approved, position) VALUES ('new','Ned','intern',0,NULL), ('old','Eleanor','cook',1,4);
    INSERT INTO bottles (id, message, approved) VALUES ('waiting','a waiting message',0), ('shown','a published message',1);
    INSERT INTO action_tokens VALUES ('ap','new','approve',0,${NOW}), ('rj','new','reject',0,${NOW});
  `);
  const env = { DB: d1, ADMIN_TOKEN: "test-admin-token" };
  const post = (handler: unknown, path: string, body: object) =>
    call(handler, new Request(`https://burkeruder.ai/api/${path}`, { method: "POST", headers: AUTH, body: JSON.stringify(body) }), env);
  const act = async (section: string, id: string, action: string) => (await post(admin, `admin?section=${section}`, { id, action, asked: true })).status;
  const get = (section: string, headers: Record<string, string> = {}) =>
    call(admin, new Request(`https://burkeruder.ai/api/admin?section=${section}`, { headers: { ...AUTH, ...headers } }), env);
  const all = (sql: string) => raw.prepare(sql).all().map((r) => ({ ...(r as object) }));
  const crew = () => all("SELECT id, approved, position FROM crew ORDER BY id");
  return { d1, raw, post, act, get, all, crew };
}

test("an action applies only to a row still in the state the list showed", async () => {
  const { act, crew, all } = setup();
  assert.equal(await act("crew", "old", "reject"), 409, "an approved member isn't rejected");
  assert.equal(await act("approved-crew", "new", "remove"), 409, "a waiting one isn't removed as a member");
  assert.equal(await act("bottles", "shown", "reject"), 409, "a published bottle isn't rejected");
  assert.equal(crew().length, 2);
  assert.equal(all("SELECT id FROM bottles").length, 2);
});

test("the same request a second time changes nothing and says so", async () => {
  const { act, crew } = setup();
  assert.equal(await act("crew", "new", "approve"), 200);
  const approved = crew();
  assert.equal(await act("crew", "new", "approve"), 409);
  assert.deepEqual(crew(), approved, "one number");
  assert.equal(await act("approved-crew", "new", "remove"), 200);
  assert.equal(await act("approved-crew", "new", "remove"), 409);
  assert.equal(await act("bottles", "waiting", "reject"), 200);
  assert.equal(await act("bottles", "waiting", "reject"), 409);
  assert.equal(await act("bottles", "waiting", "approve"), 409);
  assert.equal(await act("log", "nothing", "delete"), 409);
});

test("the same log entry sent twice is kept once", async () => {
  const { post, all } = setup();
  const entry = { day: 3, title: "Calm", body: "Nothing to report.", published: true };
  assert.equal((await post(admin, "admin?section=log", entry)).status, 200);
  const again = await post(admin, "admin?section=log", entry);
  assert.equal(again.status, 200);
  assert.equal(((await again.json()) as { message: string }).message, "That entry is already there.");
  assert.equal(all("SELECT id FROM log_entries").length, 1);
  assert.equal((await post(admin, "admin?section=log", { ...entry, day: 4 })).status, 200);
  assert.equal(all("SELECT id FROM log_entries").length, 2);
});

test("a removal that wasn't asked about changes nothing, and the next load of that page fails", async () => {
  const { raw, post, get, all } = setup();
  raw.exec("INSERT INTO log_entries (id, day, title, body) VALUES ('entry', 1, 'Calm', 'Nothing.')");
  const rows = () => [all("SELECT * FROM crew"), all("SELECT * FROM bottles"), all("SELECT * FROM log_entries")];
  const before = rows();
  for (const [section, id, action] of [["crew", "new", "reject"], ["approved-crew", "old", "remove"], ["bottles", "waiting", "reject"], ["bottles", "shown", "remove"], ["log", "entry", "delete"]]) {
    const refused = await post(admin, `admin?section=${section}`, { id, action });
    assert.equal(refused.status, 409);
    assert.equal(((await refused.json()) as { message: string }).message, "Reload this page and try again.");
    const cookie = refused.headers.get("Set-Cookie") ?? "";
    assert.match(cookie, /^admin_reload=1; Max-Age=30; Path=\/api\/admin; HttpOnly; Secure; SameSite=Strict$/);
    // A page from before has wiped that message by now; its reloads of the list show an error. Two
    // quick clicks make two reloads, and only the second one counts, so both have to fail.
    const Cookie = cookie.split(";")[0];
    assert.equal((await get(section, { Cookie })).status, 409);
    assert.equal((await get(section, { Cookie })).status, 409);
    assert.equal((await get(section, { Cookie, "X-Console": "asks" })).status, 200, "a page that asks is let through");
    assert.equal((await get(section)).status, 200);
  }
  assert.deepEqual(rows(), before);
});

test("bottles: the list holds published ones too, and each name does one thing", async () => {
  const { post, act, get, all } = setup();
  const list = (await (await get("bottles")).json()) as Array<{ id: string; approved: number }>;
  assert.deepEqual(list.map((b) => [b.id, b.approved]), [["waiting", 0], ["shown", 1]]);
  assert.equal(await act("bottles", "waiting", "remove"), 409, "a waiting one isn't taken down");
  assert.equal((await post(admin, "admin?section=bottles", { id: "shown", action: "burn", asked: true })).status, 405);
  assert.equal(await act("bottles", "shown", "remove"), 200);
  assert.deepEqual(all("SELECT id FROM bottles"), [{ id: "waiting" }]);
});

test("the public bottle address no longer approves or removes", async () => {
  const { post, all } = setup();
  const before = all("SELECT * FROM bottles");
  for (const action of ["approve", "reject", "anything"]) {
    assert.equal((await post(bottle, "bottle?action=1", { id: "shown", action })).status, 400);
    assert.equal((await post(bottle, "bottle?action=1", { id: "waiting", action })).status, 400);
  }
  assert.deepEqual(all("SELECT * FROM bottles"), before);
});

test("emailed links leave a member who has been approved meanwhile", async () => {
  for (const token of ["rj", "ap"]) {
    const { d1, act, crew } = setup();
    await act("crew", "new", "approve");
    assert.match(await (await viewAction(d1, token, NOW + 1)).text(), /Already Approved/);
    assert.match(await (await performAction(d1, token, NOW + 2)).text(), /Already Approved/);
    assert.equal(crew().length, 2, token);
  }
});

test("emailed links look again when the row changes while they work", async () => {
  for (const [token, before, change, says] of [
    ["rj", "DELETE FROM crew", "UPDATE crew SET approved = 1 WHERE id = 'new'", /Already Approved/],
    ["ap", "UPDATE crew SET approved = 1", "DELETE FROM crew WHERE id = 'new'", /Not Found/],
  ] as const) {
    const { d1, raw } = setup();
    // Makes the change just as the action is about to write.
    const late = { ...d1, prepare: (sql: string) => { if (sql.startsWith(before)) raw.exec(change); return d1.prepare(sql); } } as D1Database;
    const page = await (await performAction(late, token, NOW + 1)).text();
    assert.match(page, says, page);
    assert.doesNotMatch(page, /#null|Rejected|Welcome/);
  }
});
