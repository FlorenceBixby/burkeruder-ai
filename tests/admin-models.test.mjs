import { test } from "node:test";
import assert from "node:assert/strict";

import { CREW, SETTLE, held, open, signIn, nodes, words } from "./admin-page.mjs";

test("a signed-in owner keeps the list when only the model notes can't be loaded", async (t) => {
  for (const notes of [
    () => { throw new TypeError("no connection"); },
    () => new Response("no", { status: 500 }),
    () => new Response("not json"),
  ]) {
    const page = words(await signIn(t, notes));
    assert.ok(!page.includes("Access denied"), page);
    assert.ok(page.includes("Ned"), "the list shows");
    assert.ok(page.includes("Model notes couldn't be loaded."), page);
  }
});

test("the list doesn't wait for the model notes", async (t) => {
  const page = words(await signIn(t, () => new Promise(() => {})));
  assert.ok(page.includes("Ned"), page);
  assert.ok(!page.includes("Loading…"), page);
});

test("model notes that aren't a list count as not loaded", async (t) => {
  for (const reply of [{}, { error: "no" }, "bio", 7]) {
    const page = words(await signIn(t, () => Response.json(reply)));
    assert.ok(page.includes("Ned"), page);
    assert.ok(page.includes("Model notes couldn't be loaded."), `${JSON.stringify(reply)}: ${page}`);
  }
});

test("a sign-in that is refused still says so", async (t) => {
  const page = words(await signIn(t, () => Response.json([]), () => new Response("Unauthorized", { status: 401 })));
  assert.ok(page.includes("Access denied."));
});

test("the model line is red only when the model didn't answer or gave an error", async (t) => {
  const line = async (note) => {
    const page = await signIn(t, () => Response.json([{ tool: "bio", good: null, unclear: null, failed: null, ...note }]));
    const found = nodes(page).find((n) => n.type === "div" && n.key === "bio");
    return { text: words(found), red: found.props.style.color === "var(--accent-text, #C0392B)" };
  };
  const time = (ms) => new Date(ms).toLocaleString();

  assert.deepEqual(await line({ good: 1000, failed: 2000 }), { text: `Bio tool model: failed ${time(2000)} · last good answer ${time(1000)}`, red: true });
  assert.deepEqual(await line({ good: 1000, unclear: 2000 }), { text: `Bio tool model: no clear answer ${time(2000)} · last good answer ${time(1000)}`, red: false });
  assert.deepEqual(await line({ unclear: 3000, failed: 2000 }), { text: `Bio tool model: no clear answer ${time(3000)} · last good answer none recorded yet`, red: false });
  assert.equal((await line({ unclear: 2000, failed: 3000 })).red, true);
  assert.deepEqual(await line({ good: 4000, unclear: 2000, failed: 3000 }), { text: `Bio tool model: last good answer ${time(4000)}`, red: false });
});

const GOOD = { tool: "bio", good: 1000, unclear: null, failed: null };

test("nothing that arrives after the list sits above its buttons", async (t) => {
  const above = async (notes) => {
    const page = words(await signIn(t, notes));
    assert.ok(page.includes("✓ Approve"), page);
    return page.slice(0, page.indexOf("✓ Approve"));
  };
  const before = await above(() => new Promise(() => {}));
  assert.equal(await above(() => Response.json([GOOD, { ...GOOD, tool: "photo-check" }])), before, "when the notes arrive");
  assert.equal(await above(() => new Response("no", { status: 500 })), before, "when they can't be loaded");
});

test("entries that aren't model notes are left out", async (t) => {
  const junk = [null, 7, "bio", [], {}, { tool: "other", good: 1, unclear: null, failed: null }, { tool: "bio" }, { ...GOOD, good: "yesterday" }];
  const mixed = words(await signIn(t, () => Response.json([...junk, { ...GOOD, tool: "photo-check" }])));
  assert.ok(mixed.includes("Photo check model: last good answer"), mixed);
  assert.ok(!mixed.includes("Bio tool model"), mixed);
  assert.ok(!mixed.includes("undefined"), mixed);
  for (const reply of [[null], junk]) {
    const page = words(await signIn(t, () => Response.json(reply)));
    assert.ok(page.includes("Ned") && page.includes("Model notes couldn't be loaded."), page);
  }
});

test("notes that fail late don't hide the notes of a newer request", async (t) => {
  const slow = held();
  let asked = 0;
  const page = open(t, (section) => {
    if (section === "spend") return Response.json([]);
    if (section !== "models") return Response.json(CREW);
    return ++asked === 1 ? slow.reply : Response.json([GOOD]);
  });
  await page.click("Enter");
  await page.click("Pending Crew");
  slow.send(new Response("no", { status: 500 }));
  await SETTLE();
  const shown = words(page.render());
  assert.ok(shown.includes("Bio tool model: last good answer"), shown);
  assert.ok(!shown.includes("couldn't be loaded"), shown);
});

test("an earlier tab's late answer doesn't take the page back", async (t) => {
  for (const late of [() => Response.json([{ id: "b", message: "an old bottle", created_at: "2026-12-01" }]), () => new Response("no", { status: 500 })]) {
    const slow = held();
    const page = open(t, (section) => {
      if (section === "bottles") return slow.reply;
      if (section === "subscribers") return Response.json([{ id: "s", name: "Klaus", email: "klaus@example.test", confirmed: 1, created_at: "2026-12-01" }]);
      return Response.json(section === "models" ? [] : CREW);
    });
    await page.click("Enter");
    await page.click("Bottles");
    await page.click("Subscribers");
    slow.send(late());
    await SETTLE();
    const shown = words(page.render());
    assert.ok(shown.includes("Klaus") && !shown.includes("an old bottle"), shown);
    assert.ok(!shown.includes("Access denied"), shown);
  }
});
