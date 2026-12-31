import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react" && context.parentURL?.endsWith("/CurtainReveal.tsx")) {
      return { url: "data:text/javascript,export const useState = (v) => [v, () => {}]; export const useEffect = (run) => globalThis.effects.push(run); export const useSyncExternalStore = (_s, here) => here();", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});

test("the title and menu wait only while there is a curtain to wait for", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = new Map();
  globalThis.sessionStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  globalThis.effects = [];
  const { default: CurtainReveal, afterCurtain } = await import("../src/components/CurtainReveal.tsx");
  const slow = { delay: 1.8, duration: 0.7 };

  assert.deepEqual(afterCurtain(slow), slow); // a first visit
  CurtainReveal();
  for (const run of globalThis.effects) run();
  t.mock.timers.tick(1200);
  assert.deepEqual(afterCurtain(slow), { duration: 0 }); // it has gone: coming back home, nothing waits

  for (const [file, times] of [["views/Home", 4], ["components/Navbar", 1]]) {
    const source = readFileSync(new URL(`../src/${file}.tsx`, import.meta.url), "utf8");
    assert.equal(source.match(/transition=\{afterCurtain\(/g)?.length, times, file);
  }
});
