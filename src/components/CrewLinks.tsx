import { crewLinks, type LinkFields } from "../lib/crew-links.ts";

/** An applicant's links for the captain to read. Text only: nothing here can be clicked. */
export default function CrewLinks({ member }: { member: LinkFields }) {
  const links = crewLinks(member);
  if (!links.length) return null;
  return (
    <div style={{ marginTop: "8px", fontFamily: "Courier New, monospace", fontSize: "0.75rem", lineHeight: 1.6, color: "var(--fg)", overflowWrap: "anywhere" }}>
      {links.map((l) => (
        <div key={l.key}>
          <div>{l.label}: {l.typed}</div>
          {l.goesTo === null
            ? <div style={{ color: "var(--accent-text)" }}>&nbsp;&nbsp;won&#39;t be a link on the crew page</div>
            : l.goesTo !== l.typed && <div>&nbsp;&nbsp;goes to {l.goesTo}</div>}
        </div>
      ))}
    </div>
  );
}
