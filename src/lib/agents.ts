export type AgentTrigger = "scheduled" | "event-driven" | "concept";

export type AgentSource =
  | { kind: "github-actions"; repo: string; workflow: string; /** Visitors can't open it, so it isn't linked. */ private?: true }
  | { kind: "cloudflare-worker"; script: string };

export interface Agent {
  id: string;
  title: string;
  chapter: string;
  description: string;
  cadence: string;
  trigger: AgentTrigger;
  source?: AgentSource;
  /** Not running: the card says so instead of showing an old run. */
  offDuty?: "paused" | "retired";
  /** Who this agent reports to. The Chief of Staff reports to Burke. */
  reportsTo?: string;
  /** Marks the supervisor card — rendered first, with its reports listed under it. */
  supervisor?: boolean;
}

// Personal automations only (burke.ruder@gmail.com side). Anything doing work
// on behalf of The Interesting Group lives on TIG's own ops dashboard instead —
// keeps this site from double-counting agents that are already tracked there.
export const agents: Agent[] = [
  {
    id: "chief-of-staff",
    title: "Burke's Chief of Staff",
    chapter: "First Mate",
    description:
      "The supervisor every personal agent reports to. Keeps the ledger of what they've flagged, notices when one goes quiet, and surfaces anything that actually needs Burke — in the tools he works in, not by email.",
    cadence: "Always on · Cloudflare Durable Object",
    trigger: "event-driven",
    source: { kind: "cloudflare-worker", script: "chief-of-staff" },
    supervisor: true,
    reportsTo: "Burke",
  },
  {
    id: "hull-inspector",
    title: "The Hull Inspector",
    chapter: "Ship's Engineer",
    description:
      "Walks the repos once a day looking for known-vulnerable dependencies, lines up fixes, and leaves every merge to a human.",
    cadence: "Daily",
    trigger: "scheduled",
    source: { kind: "cloudflare-worker", script: "security-agent" },
    reportsTo: "Chief of Staff",
  },
  {
    id: "inbox-custodian",
    title: "The Inbox Custodian",
    chapter: "Rope Technician",
    description:
      "Used to triage a personal inbox each morning. Stood down in October 2026.",
    cadence: "Off duty",
    trigger: "scheduled",
    offDuty: "retired",
  },
  {
    id: "calendar-cartographer",
    title: "The Calendar Cartographer",
    chapter: "Navigation Officer",
    description:
      "Built to scan incoming email for dates buried in the fine print and add them to a shared calendar before anyone forgets.",
    cadence: "Off duty for now",
    trigger: "scheduled",
    offDuty: "paused",
  },
  {
    id: "site-keeper",
    title: "The Site Keeper",
    chapter: "Ship's Carpenter",
    description:
      "Once rebuilt this very site every month. Releases are now made by hand.",
    cadence: "Off duty",
    trigger: "scheduled",
    offDuty: "retired",
  },
  {
    id: "morning-digest",
    title: "The Weekly Digest",
    chapter: "Deep-Sea Documentarian",
    description:
      "A research briefing built to read Hacker News, GitHub, and the wider web so you don't have to.",
    cadence: "Off duty for now",
    trigger: "scheduled",
    offDuty: "paused",
  },
  {
    id: "sailing-master",
    title: "The Sailing Master",
    chapter: "Sailing Master",
    description:
      "Charts the day's training session onto the calendar, when the plan has one.",
    cadence: "Hourly by day",
    trigger: "scheduled",
    source: { kind: "cloudflare-worker", script: "personal-cron" },
  },
  {
    id: "newsletter-desk",
    title: "The Newsletter Desk",
    chapter: "Ship's Cook",
    description:
      "A public sign-up page and daily archive for a research newsletter.",
    cadence: "Planned",
    trigger: "concept",
  },
];

/** The repository behind an agent, when a visitor can open it. */
export function repoLink({ source }: Agent): string | undefined {
  return source?.kind === "github-actions" && !source.private ? `https://github.com/${source.repo}` : undefined;
}
