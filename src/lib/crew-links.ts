// Where each link on a crew card goes. The crew page, the captain's page and the email all use
// this, so what is approved is what gets published.

export type LinkKey = "site_url" | "twitter" | "github" | "linkedin" | "discord" | "instagram";
export type LinkFields = Partial<Record<LinkKey, string | null>>;

export interface CrewLink {
  key: LinkKey;
  label: string;
  /** What the applicant typed, with hidden characters spelled out. */
  typed: string;
  /** The real address, in plain ASCII; null when it isn't something we link to. */
  goesTo: string | null;
}

const PROFILES: { key: LinkKey; label: string; hosts: string[]; base: string; path?: RegExp }[] = [
  { key: "twitter", label: "X / Twitter", hosts: ["x.com", "twitter.com"], base: "https://x.com/" },
  { key: "github", label: "GitHub", hosts: ["github.com"], base: "https://github.com/" },
  { key: "linkedin", label: "LinkedIn", hosts: ["linkedin.com"], base: "https://linkedin.com/in/", path: /^in\// },
  { key: "discord", label: "Discord", hosts: ["discord.com"], base: "https://discord.com/users/", path: /^users\// },
  { key: "instagram", label: "Instagram", hosts: ["instagram.com"], base: "https://instagram.com/" },
];

/** Characters that take no space or turn text around are written out, such as [U+202E]. */
export function visible(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);
}

function webAddress(value: string): string | null {
  try {
    const u = new URL(value);
    // "https://known.site@other.site/" leads to other.site.
    return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

// Takes a handle, or an address on the right site; never leads anywhere else.
function profile(value: string, { hosts, base, path }: (typeof PROFILES)[number]): string | null {
  let handle = value.replace(/^@/, "");
  const address = /^(?:https?:\/\/)?([\w-]+(?:\.[\w-]+)+)\/([^?#]*)/i.exec(value);
  if (address) {
    const host = address[1].toLowerCase();
    if (!hosts.some((h) => host === h || host.endsWith(`.${h}`))) return null;
    handle = (path ? address[2].replace(path, "") : address[2]).replace(/\/$/, "").replace(/^@/, "");
  }
  try { handle = decodeURIComponent(handle); } catch { return null; }
  return /^[\p{L}\p{N}\p{M}_.-]{1,100}$/u.test(handle) && !/^\.+$/.test(handle) ? base + encodeURIComponent(handle) : null;
}

/** Every link the applicant gave, in the order the crew card shows them. */
export function crewLinks(member: LinkFields): CrewLink[] {
  const links: CrewLink[] = [];
  const add = (key: LinkKey, label: string, goesTo: (v: string) => string | null) => {
    const value = member[key]?.trim();
    if (value) links.push({ key, label, typed: visible(value), goesTo: goesTo(value) });
  };
  add("site_url", "Site", webAddress);
  for (const p of PROFILES) add(p.key, p.label, (v) => profile(v, p));
  return links;
}
