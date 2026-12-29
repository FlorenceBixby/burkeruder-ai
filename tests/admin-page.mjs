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

export const nodes = (node) => (Array.isArray(node) ? node.flatMap(nodes) : node?.props ? [node, ...nodes(node.props.children)] : []);
export const words = (node) => (Array.isArray(node) ? node.map(words).join("") : node?.props ? words(node.props.children) : typeof node === "string" || typeof node === "number" ? String(node) : "");

export const CREW = [{ id: "1", name: "Ned", role: "Intern", created_at: "2026-12-01" }];
export const SETTLE = () => new Promise((done) => setTimeout(done, 100));

/** Opens the page with `answer(section, request)` as the server. `click` presses a button and waits
 *  for everything that does answer; it isn't awaited itself, so a request that hangs can't hang the
 *  test. A <dialog> gets a stand-in, so what the page asks of it can be read back. */
export function open(t, answer) {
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
  const dialog = { open: false, focused: null, element: null };
  const node = {
    get open() { return dialog.open; },
    showModal: () => { dialog.open = true; },
    querySelector: () => ({ focus: () => { dialog.focused = words(nodes(dialog.element).find((n) => n.type === "button")); } }),
    close: () => { dialog.open = false; dialog.element.props.onClose(); },
  };
  const render = () => {
    at = 0;
    const tree = AdminPage();
    dialog.element = nodes(tree).find((n) => n.type === "dialog") ?? null;
    if (dialog.element) dialog.element.props.ref(node);
    else dialog.open = false;
    return tree;
  };
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url, request) => answer(new URL(url, "https://burkeruder.ai").searchParams.get("section"), request);
  const press = async (within, label, event) => {
    const buttons = nodes(within).filter((n) => n.type === "button");
    const button = buttons.find((n) => words(n) === label) ?? buttons.find((n) => words(n).includes(label));
    if (!button) throw new Error(`no button "${label}" in: ${words(within)}`);
    button.props.onClick({ clientY: 0, currentTarget: { closest: () => node }, ...event });
    await SETTLE();
  };
  const click = (label, event) => press(render(), label, event);
  /** Presses a button of the question on screen. */
  const reply = (label) => { render(); return press(dialog.element, label); };
  const question = () => { render(); return dialog.element ? words(dialog.element) : null; };
  return { render, click, reply, question, dialog };
}

/** An answer that arrives when the test says so. */
export function held() {
  let send;
  const reply = new Promise((done) => { send = done; });
  return { reply, send };
}

/** Signs in, with `notes` answering the request for the model notes and `list` the one for the crew. */
export async function signIn(t, notes, list = () => Response.json(CREW)) {
  const page = open(t, (section) => (section === "models" ? notes() : list()));
  await page.click("Enter");
  return page.render();
}

