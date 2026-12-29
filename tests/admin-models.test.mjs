import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Runs the real admin page without a browser: useState is kept here, the page is called as a
// function, and what it returns is read as a tree.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react" && context.parentURL?.endsWith("/views/Admin.tsx")) {
      return { url: "data:text/javascript,export const useState = (v) => globalThis.pageState(v);", shortCircuit: true };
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

/** Signs in, with `notes` answering the request for the model notes and `list` the one for the crew. */
async function signIn(t, notes, list = () => Response.json([{ id: "1", name: "Ned", role: "Intern", created_at: "2026-12-01" }])) {
  const state = [];
  let at = 0;
  globalThis.pageState = (first) => {
    const i = at++;
    if (!(i in state)) state[i] = first;
    return [state[i], (v) => { state[i] = typeof v === "function" ? v(state[i]) : v; }];
  };
  const render = () => { at = 0; return AdminPage(); };
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url) => (String(url).endsWith("section=models") ? notes() : list());
  // Not awaited: a request that hangs must not hang the test. Everything that does answer is in by then.
  nodes(render()).find((n) => n.type === "button" && words(n).includes("Enter")).props.onClick();
  await new Promise((done) => setTimeout(done, 100));
  return render();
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
