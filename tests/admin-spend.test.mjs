import { test } from "node:test";
import assert from "node:assert/strict";
import { CREW, nodes, words, open } from "./admin-page.mjs";

const FINE = [
  { service: "fal", day: 3, dayCap: 40, month: 12, monthCap: 400, level: null },
  { service: "anthropic", day: 0, dayCap: 300, month: 0, monthCap: 3000, level: null },
  { service: "ai", day: 1, dayCap: 100, month: 1, monthCap: 1000, level: null },
];
const CLOSE = [{ ...FINE[0], day: 32, level: "warn" }, FINE[1], { ...FINE[2], day: 100, level: "full" }];

async function signedIn(t, spend) {
  const page = open(t, (section) => (section === "spend" ? spend() : Response.json(section === "models" ? [] : CREW)));
  await page.click("Enter");
  const tree = page.render();
  const slot = nodes(tree).find((n) => n.props["data-slot"] === "spend-warning");
  return { text: words(tree), warning: words(slot), height: slot.props.style.minHeight };
}

test("today's paid calls are listed with their limits, with no warning below 80%", async (t) => {
  const page = await signedIn(t, () => Response.json(FINE));
  assert.ok(page.text.includes("Uniform pictures: 3 of 40 today (UTC), 12 of 400 this month"), page.text);
  assert.ok(page.text.includes("Bios: 0 of 300 today") && page.text.includes("Photo checks: 1 of 100 today"), page.text);
  assert.equal(page.warning, "");
});

test("a plain warning appears above the list, in a space that was already there", async (t) => {
  const page = await signedIn(t, () => Response.json(CLOSE));
  assert.equal(page.warning, "Limit reached: Photo checks. Close to the limit: Uniform pictures.");
  assert.ok(page.text.indexOf("Limit reached") < page.text.indexOf("Ned"), "above the list");
  assert.equal(page.height, (await signedIn(t, () => Response.json(FINE))).height);
});

test("spending that can't be loaded is said, and the list stays", async (t) => {
  for (const spend of [() => new Response("no", { status: 500 }), () => Response.json({}), () => Response.json(CREW), () => { throw new TypeError("no connection"); }]) {
    const page = await signedIn(t, spend);
    assert.ok(page.text.includes("Spending couldn't be loaded.") && page.text.includes("Ned"), page.text);
    assert.equal(page.warning, "");
  }
});
