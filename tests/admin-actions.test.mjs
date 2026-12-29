import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CREW, SETTLE, held, open, nodes, words } from "./admin-page.mjs";

const TWO = [...CREW, { id: "2", name: "Klaus", role: "Diver", created_at: "2026-12-02" }];
const LISTS = {
  crew: TWO,
  "approved-crew": [{ id: "3", name: "Eleanor", role: "Cook", position: 4, created_at: "2026-12-01" }],
  bottles: [{ id: "4", message: "A message about a shark", author: "Vladimir", created_at: "2026-12-01" }],
  log: [{ id: "5", day: 42, title: "Fair winds", body: "All well.", published: 1, created_at: "2026-12-01" }],
  models: [],
};

/** The page, signed in and rested. `post` answers the actions; `sent` lists what was asked for. */
async function console_(t, post = () => Response.json({ success: true, message: "Done." }), lists = LISTS) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 1) });
  const sent = [];
  const page = open(t, (section, request) => {
    if (request?.method !== "POST") return typeof lists[section] === "function" ? lists[section]() : Response.json(lists[section]);
    sent.push({ section, ...JSON.parse(request.body) });
    return post(section);
  });
  const rest = () => t.mock.timers.tick(600);
  const go = async (tab) => { await page.click(tab); rest(); };
  await go("Enter");
  return { ...page, sent, rest, go, shown: () => words(page.render()) };
}

const REMOVING = [
  { tab: "Pending Crew", button: "✕ Reject", names: "Ned", confirm: "Reject", sends: { section: "crew", id: "1", action: "reject" , asked: true } },
  { tab: "Approved Crew", button: "✕ Remove", names: "Eleanor", confirm: "Remove", sends: { section: "approved-crew", id: "3", action: "remove" , asked: true } },
  { tab: "Bottles", button: "✕ Deep Six", names: "A message about a shark", confirm: "Deep Six", sends: { section: "bottles", id: "4", action: "reject" , asked: true } },
  { tab: "Captain's Log", button: "Delete", names: "Fair winds", confirm: "Delete", sends: { section: "log", id: "5", action: "delete" , asked: true } },
];

test("everything that removes something asks first, and names it", async (t) => {
  const page = await console_(t);
  for (const { tab, button, names, confirm, sends } of REMOVING) {
    await page.go(tab);
    await page.click(button);
    assert.ok(page.question()?.includes(names), `${button}: ${page.question()}`);
    assert.equal(page.dialog.open, true);
    assert.equal(page.dialog.focused, "Cancel", "focus starts on Cancel");
    assert.deepEqual(page.sent, [], "nothing is sent by asking");

    page.rest();
    await page.reply("Cancel");
    assert.equal(page.question(), null);
    assert.deepEqual(page.sent, []);
    page.rest();

    await page.click(button);
    page.rest();
    await page.reply(confirm);
    assert.equal(page.question(), null);
    assert.deepEqual(page.sent.splice(0), [sends]);
    page.rest();
  }
});

test("the question opens away from the click, and its yes waits a moment", async (t) => {
  const page = await console_(t);
  const was = globalThis.innerHeight;
  t.after(() => { globalThis.innerHeight = was; });
  globalThis.innerHeight = 800;
  for (const [clientY, margin] of [[100, "auto auto 16px"], [700, "16px auto auto"]]) {
    await page.click("✕ Reject", { clientY });
    page.question();
    assert.equal(page.dialog.element.props.style.margin, margin);
    await page.reply("Reject"); // the second click of a double click
    assert.deepEqual(page.sent, []);
    assert.ok(page.question(), "still asking");
    let kept = false; // the same second click must not take the focus off Cancel
    page.dialog.element.props.onMouseDown({ preventDefault: () => { kept = true; } });
    assert.ok(kept);
    await page.reply("Cancel");
    page.rest();
  }
});

test("while an action is on its way, other action clicks are ignored", async (t) => {
  const slow = held();
  const page = await console_(t, () => slow.reply);
  await page.click("✓ Approve");
  page.rest();
  await page.click("✓ Approve");
  await page.click("✕ Reject");
  assert.equal(page.question(), null);
  assert.equal(page.sent.length, 1);
  assert.ok(page.shown().includes("Working…"));
  const buttons = nodes(page.render()).filter((n) => n.type === "button" && /✓|✕/.test(words(n)));
  assert.ok(buttons.length && buttons.every((b) => b.props["aria-disabled"] === true), "they say they are busy");

  slow.send(Response.json({ success: true, position: 7 }));
  await SETTLE();
  await page.click("✓ Approve"); // the list has only just appeared
  assert.equal(page.sent.length, 1);
  page.rest();
  await page.click("✓ Approve");
  assert.equal(page.sent.length, 2);
});

test("a list that has just appeared ignores action clicks for a moment", async (t) => {
  const page = await console_(t);
  await page.click("Approved Crew");
  await page.click("✕ Remove");
  assert.equal(page.question(), null);
  t.mock.timers.tick(400);
  await page.click("✕ Remove");
  assert.equal(page.question(), null);
  t.mock.timers.tick(600);
  await page.click("✕ Remove");
  assert.ok(page.question());
});

test("the second click of a double click on Cancel presses nothing underneath", async (t) => {
  const page = await console_(t);
  await page.click("✕ Reject");
  await page.reply("Cancel");
  await page.click("✓ Approve");
  assert.deepEqual(page.sent, []);
});

test("an action that finishes after a tab change doesn't bring the old tab back", async (t) => {
  const slow = held();
  const page = await console_(t, () => slow.reply);
  await page.click("✓ Approve");
  await page.go("Bottles");
  slow.send(Response.json({ success: true, position: 7 }));
  await SETTLE();
  assert.ok(page.shown().includes("A message about a shark"), page.shown());
  assert.ok(!page.shown().includes("Klaus"));
  assert.ok(page.shown().includes("Approved — position #7"));
});

test("the result stays after the list reloads, in a space that is always there", async (t) => {
  const answers = [
    () => Response.json({ success: true, position: 7 }),
    () => Response.json({ message: "Nothing changed: it was already dealt with." }, { status: 409 }),
    () => { throw new TypeError("no connection"); },
  ];
  const page = await console_(t, () => answers.shift()());
  const slot = () => nodes(page.render()).find((n) => n.props.role === "status");
  assert.equal(words(slot()), "", "there before there is anything to say");
  for (const said of ["Approved — position #7", "Nothing changed: it was already dealt with.", "No answer. Check the list before you try again."]) {
    await page.click("✓ Approve");
    page.rest();
    assert.equal(words(slot()), said);
    assert.ok(page.shown().includes("Ned"), "the list is back");
  }
});

test("a failed model check also shows above the list, in a space that is always there", async (t) => {
  const models = [{ tool: "bio", good: 1, unclear: null, failed: 2 }, { tool: "photo-check", good: 3, unclear: null, failed: null }];
  for (const [notes, warning] of [[[], ""], [models, "Failed model check: bio tool. See under the list."]]) {
    const page = await console_(t, undefined, { ...LISTS, models: notes });
    const tree = page.render();
    const slot = nodes(tree).find((n) => n.props["data-slot"] === "model-warning");
    assert.equal(words(slot), warning);
    assert.ok(words(tree).indexOf(warning) < words(tree).indexOf("✓ Approve"));
    assert.ok(slot.props.style.minHeight, "room is kept for it");
    t.mock.timers.reset();
  }
});

test("the question tells apart two people with the same name, and shows unseen characters", async (t) => {
  const twins = [
    { id: "7", name: "Ned", role: "Intern", email: "ned@one.example", created_at: "2026-12-01" },
    { id: "8", name: "Ned", role: "Pilot\u202e", email: "ned@two.example", created_at: "2026-12-02" },
  ];
  const page = await console_(t, undefined, { ...LISTS, crew: twins });
  await page.click("✕ Reject");
  assert.ok(page.question().includes("Intern · ned@one.example"), page.question());
  await page.reply("Cancel");
  page.rest();
  const second = nodes(page.render()).filter((n) => n.type === "button" && words(n) === "✕ Reject")[1];
  second.props.onClick({ clientY: 0 });
  assert.ok(page.question().includes("Pilot[U+202E] · ned@two.example"), page.question());
  await page.reply("Cancel");
  page.rest();
  await page.go("Captain's Log");
  await page.click("Delete");
  assert.ok(page.question().includes("All well."), page.question());
});

test("a published bottle can be taken down, after the same question", async (t) => {
  const shown = [{ id: "9", message: "A published note", approved: 1, created_at: "2026-12-01" }];
  const page = await console_(t, undefined, { ...LISTS, bottles: shown });
  await page.go("Bottles");
  assert.ok(!page.shown().includes("Surface"));
  await page.click("✕ Take down");
  assert.ok(page.question().includes("A published note"));
  page.rest();
  await page.reply("Take down");
  assert.deepEqual(page.sent, [{ section: "bottles", id: "9", action: "remove", asked: true }]);
});

test("the page says it asks, each time it loads a list", async (t) => {
  const page = await console_(t);
  const real = globalThis.fetch;
  const said = [];
  globalThis.fetch = (url, request) => { said.push(request.headers["X-Console"]); return real(url, request); };
  await page.go("Bottles");
  assert.deepEqual(said, ["asks", "asks"]);
});

test("quick clicks keep being ignored until they stop", async (t) => {
  const page = await console_(t);
  await page.click("✓ Approve");
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(250);
    await page.click("✓ Approve");
  }
  assert.equal(page.sent.length, 1);
  page.rest();
  await page.click("✓ Approve");
  assert.equal(page.sent.length, 2);
});

test("a list that comes back after a tab fails to load also waits", async (t) => {
  const page = await console_(t, undefined, { ...LISTS, bottles: () => new Response("no", { status: 500 }) });
  await page.click("Bottles");
  await page.click("✓ Approve");
  assert.deepEqual(page.sent, []);
  page.rest();
  await page.click("✓ Approve");
  assert.equal(page.sent.length, 1);
});

test("the result stays when the list can't be reloaded, and the buttons come back", async (t) => {
  let fine = true;
  const page = await console_(t, () => { fine = false; return Response.json({ success: true, position: 7 }); },
    { ...LISTS, crew: () => (fine ? Response.json(TWO) : new Response("no", { status: 500 })) });
  await page.click("✓ Approve");
  assert.ok(page.shown().includes("Approved — position #7 The list couldn't be reloaded."), page.shown());
  page.rest();
  await new Promise((done) => setTimeout(done, 600));
  const approve = nodes(page.render()).find((n) => n.type === "button" && words(n) === "✓ Approve");
  assert.equal(approve.props["aria-disabled"], false);
});

test("a key held down presses a button once", async (t) => {
  const page = await console_(t);
  const { onKeyDown } = page.render().props;
  const stopped = (key, repeat, tagName) => {
    let is = false;
    onKeyDown({ key, repeat, target: { tagName }, preventDefault: () => { is = true; } });
    return is;
  };
  assert.equal(stopped("Enter", true, "BUTTON"), true);
  assert.equal(stopped("Enter", false, "BUTTON"), false);
  assert.equal(stopped("Enter", true, "TEXTAREA"), false, "new lines can still be held");
});

test("a scrollbar coming or going doesn't move the console", () => {
  const css = readFileSync(new URL("../src/styles/globals.css", import.meta.url), "utf8");
  assert.match(css, /html:has\(\.captains-console\)\s*\{\s*scrollbar-gutter: stable;/);
  // The gutter alone isn't honoured everywhere with this site's own scrollbar, so the track stays.
  assert.match(css, /html:has\(\.captains-console\)\s*\{[^}]*overflow: hidden scroll;/);
  assert.match(readFileSync(new URL("../src/views/Admin.tsx", import.meta.url), "utf8"), /className="captains-console"/);
});
