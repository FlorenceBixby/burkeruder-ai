// The content policy in public/_headers, finished and checked for every build.
//
// Browsers run only the inline scripts and use only the inline <style> blocks whose hash the
// policy names. The build writes those hashes, so they always belong to the pages beside them.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// What public/_headers says where the hashes go.
const SCRIPTS = "'inline-scripts'";
const STYLES = "'inline-styles'";
// Cloudflare ignores a longer line.
const LONGEST_LINE = 2000;

// How many different inline scripts and styles the pages hold together. The build gives each a
// hash, so a new one would be allowed without anyone deciding it. Change a number here when a
// new one is meant to be there, or an old one is gone.
const INLINE_COUNTS = { script: 3, style: 2 };

const ELEMENT = /<([a-z][\w-]*)\b((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;
const ATTRIBUTE = /([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g;

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#(?:39|x27);/gi, "'").replace(/&amp;/g, "&");

/** Every element in a page: its name, attributes and, for a script or style, what it holds. */
function elements(html) {
  const found = [];
  const next = new RegExp(ELEMENT);
  for (let m; (m = next.exec(html)); ) {
    const name = m[1].toLowerCase();
    const attrs = Object.fromEntries([...m[2].matchAll(ATTRIBUTE)].map((a) => [a[1].toLowerCase(), decode(a[2] ?? a[3] ?? a[4] ?? "")]));
    let text = "";
    if (name === "script" || name === "style") {
      const end = html.slice(next.lastIndex).search(new RegExp(`</${name}`, "i"));
      text = html.slice(next.lastIndex, end < 0 ? undefined : next.lastIndex + end).replace(/\r\n?/g, "\n");
      next.lastIndex += text.length;
    }
    found.push({ name, attrs, text });
  }
  return found;
}

const hash = (text) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const start = (text) => `"${text.trim().replace(/\s+/g, " ").slice(0, 60)}"`;
const isInline = (e) => (e.name === "script" && !("src" in e.attrs)) || e.name === "style";

/** The header lines for every page, as [name, value]. A name may come twice. */
export function pageHeaders(file) {
  const rule = file.split(/^\/\*[ \t]*$/m)[1] ?? "";
  return rule.split(/^\S/m)[0].split("\n").filter((l) => l.trim()).map((l) => {
    const i = l.indexOf(":");
    return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
  });
}

export const parsePolicy = (value) =>
  Object.fromEntries(value.split(";").map((d) => d.trim().split(/\s+/)).filter(([name]) => name).map(([name, ...rest]) => [name, rest]));

const onLoading = (values) => values.map(parsePolicy).find((p) => p["script-src"]);

/** The policy on what pages may load, whether it blocks or only reports. */
export function contentPolicy(file) {
  return onLoading(pageHeaders(file).filter(([name]) => /^content-security-policy(-report-only)?$/i.test(name)).map(([, value]) => value));
}

/** Puts the hashes of the pages' inline scripts and styles where public/_headers asks for them. */
export function fillPolicy(file, pages) {
  const inline = Object.values(pages).flatMap(elements).filter(isInline);
  const hashes = (name) => [...new Set(inline.filter((e) => e.name === name).map((e) => hash(e.text)))].sort().join(" ");
  return file.replaceAll(SCRIPTS, () => hashes("script")).replaceAll(STYLES, () => hashes("style"));
}

const LINKS = { stylesheet: "style-src-elem", modulepreload: "script-src", icon: "img-src", "apple-touch-icon": "img-src" };
const PRELOADS = { script: "script-src", style: "style-src-elem", image: "img-src", font: "font-src" };
const SOURCES = { script: "script-src", img: "img-src", video: "media-src", audio: "media-src", source: "media-src", iframe: "frame-src" };

const cssLoads = (css) => [
  ...[...css.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)/gi)].map((m) => ["style-src-elem", m[1]]),
  // The url() of a @font-face is a font; any other is a picture.
  ...[...css.matchAll(/(@font-face\s*\{[^}]*\})|url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))/gi)].flatMap((m) =>
    m[1] ? [...m[1].matchAll(/url\(\s*["']?([^"')\s]+)/gi)].map((u) => ["font-src", u[1]]) : [["img-src", m[2] ?? m[3] ?? m[4]]]),
];

function loads({ name, attrs, text }) {
  const found = [];
  if (SOURCES[name] && attrs.src) found.push([SOURCES[name], attrs.src]);
  if (attrs.srcset) found.push(...attrs.srcset.split(/,\s+/).map((s) => ["img-src", s.trim().split(/\s+/)[0]]));
  if (name === "video" && attrs.poster) found.push(["img-src", attrs.poster]);
  if (name === "link") {
    for (const rel of (attrs.rel ?? "").toLowerCase().split(/\s+/)) {
      const directive = rel === "preload" ? PRELOADS[attrs.as] : LINKS[rel];
      if (directive) found.push([directive, attrs.href]);
    }
  }
  return [...found, ...cssLoads(attrs.style ?? ""), ...cssLoads(name === "style" ? text : "")];
}

const SITE = "https://burkeruder.ai";

/** Whether the policy lets a page load this address. */
export function allows(policy, directive, address) {
  const list = policy[directive] ?? policy["default-src"] ?? [];
  const url = new URL(address, `${SITE}/`);
  if (url.origin === SITE) return list.includes("'self'");
  return list.includes(url.origin === "null" ? url.protocol : url.origin);
}

function pageProblems(policy, html) {
  const problems = [];
  for (const e of elements(html)) {
    problems.push(...notListed(policy, loads(e)));
    const list = policy[e.name === "script" ? "script-src" : "style-src-elem"] ?? [];
    if (isInline(e) && !list.includes(hash(e.text))) problems.push(`the policy has no hash for the inline ${e.name} ${start(e.text)}`);
    // Before such a script runs after a page change, Astro waits for a data: script, which the policy stops.
    if (e.name === "script" && isInline(e) && e.attrs.type === "module") problems.push("an inline module script; keep it in a file of its own");
    const handler = Object.keys(e.attrs).find((a) => /^on[a-z]+$/.test(a));
    if (handler) problems.push(`${handler}="…" on <${e.name}> can't run`);
    if (["href", "src", "action"].some((a) => /^\s*javascript:/i.test(e.attrs[a] ?? ""))) problems.push(`a javascript: address on <${e.name}> can't run`);
  }
  return [...new Set(problems)];
}

const notListed = (policy, found) =>
  found.filter(([directive, address]) => !allows(policy, directive, address)).map(([directive, address]) => `${directive} doesn't list ${address.slice(0, 100)}`);

/** What the policy would stop on the built pages. `files` holds the .html and .css files. */
export function policyProblems(file, files) {
  const policy = contentPolicy(file);
  if (!policy) return ["_headers: no policy on what the pages may load"];
  const tooLong = pageHeaders(file).filter(([name, value]) => name.length + value.length + 4 > LONGEST_LINE).map(([name]) => `_headers: the ${name} line is too long`);
  return [...tooLong, ...Object.entries(files).flatMap(([path, content]) =>
    (path.endsWith(".css") ? [...new Set(notListed(policy, cssLoads(content)))] : pageProblems(policy, content)).map((p) => `${path}: ${p}`))];
}

/** What stops on a live page, from the headers it came with. A policy that only reports stops nothing. */
export function livePageProblems(headers, html) {
  // Several policies arrive as one header, with commas between them.
  const policy = (name) => onLoading((headers.get(name) ?? "").split(","));
  const enforced = policy("content-security-policy");
  if (enforced) return pageProblems(enforced, html);
  return policy("content-security-policy-report-only") ? [] : ["came without the content policy"];
}

/** Whether the pages hold a different number of inline scripts or styles than INLINE_COUNTS says. */
export function inlineCountProblems(files) {
  const inline = Object.entries(files).filter(([path]) => path.endsWith(".html")).flatMap(([, html]) => elements(html)).filter(isInline);
  return Object.entries(INLINE_COUNTS).flatMap(([name, expected]) => {
    const texts = [...new Set(inline.filter((e) => e.name === name).map((e) => e.text))];
    if (texts.length === expected) return [];
    return [`the pages hold ${texts.length} different inline ${name}s, not ${expected}. If that is on purpose, change the number in INLINE_COUNTS in scripts/content-policy.mjs. They are: ${texts.map(start).join(", ")}`];
  });
}

function readFolder(folder, ending) {
  const names = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((f) => ending.test(f)).sort();
  return Object.fromEntries(names.map((f) => [f, readFileSync(join(folder, f), "utf8")]));
}

/** Checks a built folder as it stands. */
export function checkFolder(folder) {
  const files = readFolder(folder, /\.(html|css)$/);
  return [...policyProblems(readFileSync(join(folder, "_headers"), "utf8"), files), ...inlineCountProblems(files)];
}

/** The build step, for astro.config.mjs. */
export default function contentPolicyStep() {
  return {
    name: "content-policy",
    hooks: {
      "astro:build:done": ({ dir }) => {
        const folder = fileURLToPath(dir);
        const headers = join(folder, "_headers");
        writeFileSync(headers, fillPolicy(readFileSync(headers, "utf8"), readFolder(folder, /\.html$/)));
        const problems = checkFolder(folder);
        if (problems.length) throw new Error(`the content policy doesn't fit the pages:\n  ${problems.join("\n  ")}`);
      },
    },
  };
}
