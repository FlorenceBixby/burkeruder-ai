import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});

const { default: AgentCard } = await import("../src/components/AgentCard.tsx");
const { agents } = await import("../src/lib/agents.ts");

// The cards as the agents page draws them from an answer, read as the words on each one.
const draw = (statuses) => agents.map((agent, index) =>
  renderToStaticMarkup(createElement(AgentCard, { agent, index, status: statuses[agent.id] })).replace(/<[^>]+>/g, "|"));

const run = { status: "ok", lastRun: "2026-12-29T19:49:07Z" };
const deploy = { status: "deployed", lastRun: "2026-12-19T23:55:06Z" };
const none = { status: "unknown", lastRun: null };

// What the live status address answered before this release, still stored for a few minutes after it.
const OLD_ANSWER = {
  "chief-of-staff": deploy, "hull-inspector": deploy, "inbox-custodian": run, "calendar-cartographer": run,
  "site-keeper": run, "morning-digest": none, "sailing-master": run, "newsletter-desk": none,
};

test("an answer from before this release draws the three cards, and an old run time is not shown as a deploy", () => {
  const cards = draw(OLD_ANSWER);
  assert.equal(cards.length, 3);
  assert.match(cards[1], /\|Active\|/);
  assert.match(cards[2], /\|Unknown\|/);
  assert.doesNotMatch(cards[2], /Deployed/);
});

for (const [name, entry] of [
  ["an unfamiliar status", { status: "paused", lastRun: run.lastRun }],
  ["a word every object has", { status: "constructor", lastRun: run.lastRun }],
  ["no status", {}],
  ["a null entry", null],
  ["a missing entry", undefined],
]) {
  test(`${name} reads as unknown on every card`, () => {
    const cards = draw(Object.fromEntries(agents.map((a) => [a.id, entry])));
    assert.equal(cards.length, 3);
    // The Chief of Staff's pill says what starts it instead of its status.
    for (const card of cards.slice(1)) assert.match(card, /\|Unknown\|/);
    for (const card of cards) assert.doesNotMatch(card, /Deployed/);
  });
}

test("an empty answer draws the three cards", () => {
  const cards = draw({});
  assert.equal(cards.length, 3);
  for (const card of cards.slice(1)) assert.match(card, /\|Unknown\|/);
});
