import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Storage that can be read and never written, with React's hooks played by hand. A file of its
// own, because the curtain decides once for each page load.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react" && context.parentURL?.endsWith("/CurtainReveal.tsx")) {
      const hooks = ["useState", "useEffect", "useSyncExternalStore"];
      return { url: `data:text/javascript,${hooks.map((h) => `export const ${h} = (...a) => globalThis.curtainHooks.${h}(...a);`).join("")}`, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});

test("no curtain where the visit can't be saved", async () => {
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { getItem: () => null, setItem: () => { throw new DOMException("full", "QuotaExceededError"); } },
  });
  const effects = [];
  let shown;
  globalThis.curtainHooks = {
    useState: (first) => [first, () => {}],
    useEffect: (run) => effects.push(run),
    useSyncExternalStore: (_subscribe, here) => (shown = here()),
  };
  const { default: CurtainReveal } = await import("../src/components/CurtainReveal.tsx");

  CurtainReveal();
  assert.equal(shown, false);
  for (const run of effects) assert.doesNotThrow(() => run()?.());
});
