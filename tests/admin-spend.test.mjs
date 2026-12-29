import { test } from "node:test";
import assert from "node:assert/strict";
import { CREW, nodes, words, open } from "./admin-page.mjs";

const service = (name, day, dayCap, month, monthCap, dayLevel = null, monthLevel = null) => ({ service: name, day, dayCap, dayLevel, month, monthCap, monthLevel });
const FINE = [service("fal", 3, 40, 12, 400), service("anthropic", 0, 300, 0, 3000), service("ai", 1, 100, 1, 1000)];
const CLOSE = [service("fal", 32, 40, 330, 400, "warn", "warn"), FINE[1], service("ai", 1, 100, 1000, 1000, null, "full")];

async function signedIn(t, spend) {
  const page = open(t, (section) => (section === "spend" ? spend() : Response.json(section === "models" ? [] : CREW)));
  await page.click("Enter");
  const tree = page.render();
  const slot = nodes(tree).find((n) => n.props["data-slot"] === "spend-warning");
  return { tree, text: words(tree), warning: words(slot), height: slot.props.style.minHeight, live: slot.props["aria-live"], color: slot.props.style.color };
}

test("today's paid calls are listed with their limits, with no warning below 80%", async (t) => {
  const page = await signedIn(t, () => Response.json(FINE));
  assert.ok(page.text.includes("Uniform pictures: 3 of 40 today (UTC), 12 of 400 this month"), page.text);
  assert.ok(page.text.includes("Bios: 0 of 300 today") && page.text.includes("Photo checks: 1 of 100 today"), page.text);
  assert.equal(page.warning, "");
});

test("a plain warning appears above the list, in a space that was already there", async (t) => {
  const page = await signedIn(t, () => Response.json(CLOSE));
  assert.equal(page.warning, "Limit reached: Photo checks (this month). Close to the limit: Uniform pictures (today, this month).");
  assert.equal(page.live, "polite", "read out when it appears");
  assert.equal(page.color, "var(--accent-text, #C0392B)");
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

test("only the count that is close is marked, not the whole line", async (t) => {
  const { tree } = await signedIn(t, () => Response.json(CLOSE));
  const marked = nodes(tree).filter((n) => n.type === "span" && n.props.style?.color === "var(--accent-text, #C0392B)").map(words);
  assert.deepEqual(marked, ["32 of 40 today (UTC)", "330 of 400 this month", "1000 of 1000 this month"]);
});
