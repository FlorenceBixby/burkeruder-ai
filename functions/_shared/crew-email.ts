import { escapeHtml, headerSafe, httpUrlOrEmpty } from "./html.ts";
import { crewLinks, type LinkFields } from "../../src/lib/crew-links.ts";
import { NOT_CHECKED } from "./photo-check.ts";

export interface ApplicantEmailInput {
  name: string;
  role: string;
  bio?: string | null;
  email?: string | null;
  links?: LinkFields;
  photoSrc?: string | null; // absolute URL of the applicant photo, if any
  photoChecked?: boolean;
  approveUrl: string;
  rejectUrl: string;
}

// Every submitted value is escaped. Links and the photo src are validated, then escaped.
export function buildApplicantEmail(i: ApplicantEmailInput): { subject: string; text: string; html: string } {
  const e = escapeHtml;
  const photo = httpUrlOrEmpty(i.photoSrc);
  const photoHtml = photo
    ? `<img src="${e(photo)}" alt="" style="width:120px;height:120px;object-fit:cover;display:block;margin-bottom:16px;" />`
    : "";
  const warning = photo && !i.photoChecked ? NOT_CHECKED : "";
  const links = crewLinks(i.links ?? {}).map((l) =>
    `${l.label}: ${l.typed}${l.goesTo === null ? " (not a link on the crew page)" : l.goesTo === l.typed ? "" : ` (goes to ${l.goesTo})`}`);
  const approve = e(httpUrlOrEmpty(i.approveUrl));
  const reject = e(httpUrlOrEmpty(i.rejectUrl));

  const html = `
    <div style="font-family:Georgia,serif;max-width:560px;margin:0 auto;padding:32px;background:#F5F0E8;color:#1a1a1a;">
      <div style="font-family:'Courier New',monospace;font-size:10px;letter-spacing:3px;text-transform:uppercase;color:#888;margin-bottom:24px;">TEAM ZISSOU — NEW RECRUIT</div>
      ${photoHtml}
      ${warning ? `<p style="font-family:'Courier New',monospace;font-size:13px;font-weight:bold;color:#C0392B;margin-bottom:16px;">${warning}</p>` : ""}
      <h2 style="font-style:italic;margin:0 0 4px;">${e(i.name)}</h2>
      <div style="font-family:'Courier New',monospace;font-size:11px;color:#C0392B;letter-spacing:2px;text-transform:uppercase;margin-bottom:16px;">${e(i.role)}</div>
      ${i.bio ? `<p style="font-family:'Courier New',monospace;font-size:13px;color:#555;line-height:1.7;margin-bottom:20px;">${e(i.bio)}</p>` : ""}
      ${i.email ? `<div style="font-family:'Courier New',monospace;font-size:11px;color:#888;margin-bottom:4px;">${e(i.email)}</div>` : ""}
      ${links.map((l) => `<div style="font-family:'Courier New',monospace;font-size:12px;color:#555;margin-bottom:4px;">${e(l)}</div>`).join("")}
      <div style="display:flex;gap:12px;margin-top:24px;">
        <a href="${approve}" style="display:inline-block;padding:12px 28px;background:#2d6a4f;color:#F5F0E8;font-family:'Courier New',monospace;font-size:11px;letter-spacing:2px;text-transform:uppercase;text-decoration:none;">✓ APPROVE</a>
        <a href="${reject}" style="display:inline-block;padding:12px 28px;background:#6a2d2d;color:#F5F0E8;font-family:'Courier New',monospace;font-size:11px;letter-spacing:2px;text-transform:uppercase;text-decoration:none;">✕ REJECT</a>
      </div>
    </div>`;

  return {
    subject: `New crew application: ${headerSafe(i.name)}`,
    // The mailer assembles raw MIME with a guessable boundary, so submitted text must not
    // be able to start a new line (and with it a fake MIME part) in the plain-text body.
    text: `${headerSafe(i.name)} wants to join as ${headerSafe(i.role)}.\n\n${headerSafe(i.bio)}\n\n${links.length ? `${links.join("\n")}\n\n` : ""}${warning ? `${warning}\n\n` : ""}Approve: ${i.approveUrl}\nReject: ${i.rejectUrl}`,
    html,
  };
}
