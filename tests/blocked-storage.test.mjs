import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// The parts that stay on screen (the curtain and the theme, beside the menu), run with React's
// hooks played by hand and with storage that throws, as a browser does when the visitor blocks it.
// An error in any of them takes the menu away too.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react" && /\/(CurtainReveal|ThemeProvider)\.tsx$/.test(context.parentURL ?? "")) {
      const hooks = ["useState", "useEffect", "useSyncExternalStore", "useContext", "createContext"];
      return { url: `data:text/javascript,${hooks.map((h) => `export const ${h} = (...a) => globalThis.curtainHooks.${h}(...a);`).join("")}`, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});

test("the curtain copes with blocked storage, and then doesn't show", async () => {
  for (const name of ["localStorage", "sessionStorage"]) {
    Object.defineProperty(globalThis, name, { configurable: true, get: () => { throw new DOMException("blocked", "SecurityError"); } });
  }
  const effects = [];
  let shown;
  globalThis.curtainHooks = {
    useState: (first) => [first, () => {}],
    useEffect: (run) => effects.push(run),
    useSyncExternalStore: (_subscribe, here) => (shown = here()),
  };
  const { default: CurtainReveal } = await import("../src/components/CurtainReveal.tsx");

  assert.doesNotThrow(() => CurtainReveal());
  assert.equal(shown, false);
  for (const run of effects) assert.doesNotThrow(() => run()?.());
});

test("with blocked storage the chosen theme stays through a page change", async () => {
  const attributes = new Map();
  const page = Object.assign(new EventTarget(), {
    documentElement: { setAttribute: (name, value) => attributes.set(name, value) },
  });
  globalThis.document = page;
  let effects = [];
  globalThis.curtainHooks = {
    createContext: () => ({ Provider: "provider" }),
    useEffect: (run) => effects.push(run),
    useSyncExternalStore: (_subscribe, here) => here(),
  };
  const { ThemeProvider } = await import("../src/components/ThemeProvider.tsx");
  let cleanups = [];
  const render = () => {
    for (const cleanup of cleanups) cleanup?.();
    effects = [];
    const tree = ThemeProvider({ children: null });
    cleanups = effects.map((run) => run());
    return tree.props.value;
  };

  render().toggle();
  assert.equal(render().theme, "dark");
  attributes.clear(); // what a page change does to <html>
  page.dispatchEvent(new Event("astro:after-swap"));
  assert.equal(attributes.get("data-theme"), "dark");
});
