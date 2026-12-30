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
  assert.equal(page.warning, "Limit reached: Photo checks. Close to the limit: Uniform pictures.");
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

test("in every mix, the line names each service once and no window", async (t) => {
  const levels = [null, "warn", "full"];
  const windows = levels.flatMap((day) => levels.map((month) => [day, month]));
  const names = { fal: "Uniform pictures", anthropic: "Bios", ai: "Photo checks" };
  const worst = (pair) => (pair.includes("full") ? "full" : pair.includes("warn") ? "warn" : null);
  // Each service in each of its nine states, with the other two moving alongside.
  for (let a = 0; a < 9; a++) for (let b = 0; b < 9; b++) {
    const picked = [windows[a], windows[b], windows[(a + b) % 9]];
    const counts = Object.keys(names).map((s, i) => service(s, 1, 10, 1, 100, ...picked[i]));
    const { warning } = await signedIn(t, () => Response.json(counts));
    const under = (level) => Object.values(names).filter((_, i) => worst(picked[i]) === level).join(", ");
    const expected = [["Limit reached", under("full")], ["Close to the limit", under("warn")]].filter(([, n]) => n).map(([what, n]) => `${what}: ${n}.`).join(" ");
    assert.equal(warning, expected, JSON.stringify(picked));
    for (const name of Object.values(names)) assert.ok(warning.split(name).length <= 2, warning);
    assert.ok(!/today|month/i.test(warning), warning);
  }
});
