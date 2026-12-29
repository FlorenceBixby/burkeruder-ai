import { escapeHtml } from "./html.ts";

// public/_headers covers the site's own pages; these are the same for pages the API makes.
const HEADERS = {
  "Content-Type": "text/html;charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=15552000",
  "Cache-Control": "no-store",
};

// Standalone confirmation page for the approve/reject links. `title` and `message`
// may contain submitted text (an applicant's name), so both are escaped here.
export function renderActionPage(title: string, message: string, color: string): Response {
  const t = escapeHtml(title);
  const m = escapeHtml(message);
  const c = /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : "#888";
  return new Response(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${t} — Team Zissou</title>
    <style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:Georgia,serif;background:#F5F0E8;color:#1a1a1a;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}</style>
    </head><body>
    <div style="max-width:480px;text-align:center;padding:48px 40px;background:#fff;border:2px solid #ddd;position:relative;">
      <div style="position:absolute;top:0;left:0;right:0;height:4px;background:${c}"></div>
      <div style="font-family:'Courier New',monospace;font-size:10px;letter-spacing:3px;color:#888;text-transform:uppercase;margin-bottom:24px;">TEAM ZISSOU</div>
      <h1 style="font-style:italic;font-size:1.8rem;margin-bottom:16px;color:${c}">${t}</h1>
      <p style="font-family:'Courier New',monospace;font-size:0.8rem;color:#555;line-height:1.8;overflow-wrap:anywhere;">${m}</p>
      <a href="https://burkeruder.ai/crew" style="display:inline-block;margin-top:32px;padding:10px 24px;border:2px solid #ddd;font-family:'Courier New',monospace;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#555;text-decoration:none;">View the Manifest</a>
    </div>
    </body></html>`,
    { headers: HEADERS }
  );
}

// Confirmation page shown when the emailed link is OPENED. Viewing it changes nothing;
// state only changes when the button below POSTs. `postPath` is built by the caller.
export function renderConfirmPage(opts: {
  heading: string;
  /** Our own words, kept apart from the submitted text in `message`. */
  note?: string;
  message: string;
  buttonLabel: string;
  color: string;
  postPath: string;
}): Response {
  const t = escapeHtml(opts.heading);
  const m = escapeHtml(opts.message);
  const note = opts.note ? `<p style="font-family:'Courier New',monospace;font-size:0.85rem;font-weight:bold;color:#C0392B;line-height:1.6;margin-bottom:16px;">${escapeHtml(opts.note)}</p>` : "";
  const b = escapeHtml(opts.buttonLabel);
  const c = /^#[0-9a-fA-F]{3,8}$/.test(opts.color) ? opts.color : "#888";
  const action = escapeHtml(opts.postPath);
  return new Response(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${t} — Team Zissou</title>
    <style>*{margin:0;padding:0;box-sizing:border-box}body{font-family:Georgia,serif;background:#F5F0E8;color:#1a1a1a;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}button{cursor:pointer}</style>
    </head><body>
    <div style="max-width:480px;text-align:center;padding:48px 40px;background:#fff;border:2px solid #ddd;position:relative;">
      <div style="position:absolute;top:0;left:0;right:0;height:4px;background:${c}"></div>
      <div style="font-family:'Courier New',monospace;font-size:10px;letter-spacing:3px;color:#888;text-transform:uppercase;margin-bottom:24px;">TEAM ZISSOU</div>
      <h1 style="font-style:italic;font-size:1.8rem;margin-bottom:16px;color:${c}">${t}</h1>
      ${note}
      <p style="font-family:'Courier New',monospace;font-size:0.8rem;color:#555;line-height:1.8;overflow-wrap:anywhere;">${m}</p>
      <form method="POST" action="${action}" style="margin-top:32px;">
        <button type="submit" style="padding:12px 32px;background:${c};border:none;color:#F5F0E8;font-family:'Courier New',monospace;font-size:12px;letter-spacing:2px;text-transform:uppercase;">${b}</button>
      </form>
    </div>
    </body></html>`,
    { headers: HEADERS }
  );
}
