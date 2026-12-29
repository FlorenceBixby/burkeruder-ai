import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Runs the real admin page without a browser: useState is kept here, the page is called as a
// function, and what it returns is read as a tree.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react" && context.parentURL?.endsWith("/views/Admin.tsx")) {
      return { url: "data:text/javascript,export const useState = (v) => globalThis.pageState(v); export const useRef = (v) => globalThis.pageRef(v);", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const path = new URL(`../src/${specifier.slice(2)}`, import.meta.url).href;
      try { return next(`${path}.ts`, context); } catch { return next(`${path}.tsx`, context); }
    }
    return next(specifier, context);
  },
});
const { default: AdminPage } = await import("../src/views/Admin.tsx");

const nodes = (node) => (Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : []);
const words = (node) => (Array.isArray(node) ? node.map(words).join("") : node?.props ? words(node.props.children) : typeof node === "string" || typeof node === "number" ? String(node) : "");

const CREW = [{ id: "1", name: "Ned", role: "Intern", created_at: "2026-12-01" }];
const SETTLE = () => new Promise((done) => setTimeout(done, 100));

/** Opens the page with `answer(section)` as the server. `click` presses a button and waits for
 *  everything that does answer; it isn't awaited itself, so a request that hangs can't hang the test. */
function open(t, answer) {
  const state = [];
  let at = 0;
  const keep = (first) => {
    const i = at++;
    if (!(i in state)) state[i] = first;
    return i;
  };
  globalThis.pageState = (first) => {
    const i = keep(first);
    return [state[i], (v) => { state[i] = typeof v === "function" ? v(state[i]) : v; }];
  };
  globalThis.pageRef = (first) => state[keep({ current: first })];
  const render = () => { at = 0; return AdminPage(); };
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url) => answer(new URL(url, "https://burkeruder.ai").searchParams.get("section"));
  const click = async (label) => {
    nodes(render()).find((n) => n.type === "button" && words(n).includes(label)).props.onClick();
    await SETTLE();
  };
  return { render, click };
}

/** An answer that arrives when the test says so. */
function held() {
  let send;
  const reply = new Promise((done) => { send = done; });
  return { reply, send };
}

/** Signs in, with `notes` answering the request for the model notes and `list` the one for the crew. */
async function signIn(t, notes, list = () => Response.json(CREW)) {
  const page = open(t, (section) => (section === "models" ? notes() : list()));
  await page.click("Enter");
  return page.render();
}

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
    return { text: words(found), red: found.props.style.color === "#C0392B" };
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
    await page.click("Pending Bottles");
    await page.click("Subscribers");
    slow.send(late());
    await SETTLE();
    const shown = words(page.render());
    assert.ok(shown.includes("Klaus") && !shown.includes("an old bottle"), shown);
    assert.ok(!shown.includes("Access denied"), shown);
  }
});
