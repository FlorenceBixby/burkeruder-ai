export type AgentTrigger = "scheduled" | "event-driven";

export interface Agent {
  id: string;
  title: string;
  chapter: string;
  description: string;
  cadence: string;
  trigger: AgentTrigger;
  /** The Cloudflare Worker it runs on. */
  worker: string;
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
    worker: "chief-of-staff",
    supervisor: true,
    reportsTo: "Burke",
  },
  {
    id: "hull-inspector",
    title: "The Hull Inspector",
    chapter: "Ship's Engineer",
    description:
      "Walks the repos once a day looking for known-vulnerable dependencies and lines up the fixes. It never merges anything itself.",
    cadence: "Daily",
    trigger: "scheduled",
    worker: "security-agent",
    reportsTo: "Chief of Staff",
  },
  {
    id: "sailing-master",
    title: "The Sailing Master",
    chapter: "Sailing Master",
    description:
      "Charts the day's training session onto the calendar, when the plan has one.",
    cadence: "Hourly by day",
    trigger: "scheduled",
    worker: "personal-cron",
  },
];
