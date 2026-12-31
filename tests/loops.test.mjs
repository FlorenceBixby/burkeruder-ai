import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react" && context.parentURL?.endsWith("/Loops.tsx")) {
      return { url: "data:text/javascript,export const useState = (v) => [v, (now) => globalThis.seen.push(now)]; export const useEffect = (run) => run(); export const useRef = (v) => ({ current: v });", shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { useInSight } = await import("../src/components/Loops.tsx");

test("after fast scrolling, the newest report decides whether something is on the screen", () => {
  let report;
  globalThis.seen = [];
  globalThis.IntersectionObserver = class {
    constructor(run) { report = run; }
    observe() {}
    disconnect() {}
  };
  globalThis.document = { hidden: false, addEventListener: () => {}, removeEventListener: () => {} };
  useInSight({ current: {} });
  // Gone and back again before the browser got round to saying so.
  report([{ isIntersecting: false }, { isIntersecting: true }]);
  assert.equal(globalThis.seen.at(-1), true);
  report([{ isIntersecting: true }, { isIntersecting: false }]);
  assert.equal(globalThis.seen.at(-1), false);
});
