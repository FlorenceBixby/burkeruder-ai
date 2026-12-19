// Escaping helpers for any user-submitted text that ends up in HTML or in an email header.

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "`": "&#96;",
};

// Safe for HTML text nodes AND quoted attribute values.
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"'`]/g, (c) => ENTITIES[c]);
}

// Collapses CR/LF (and other control chars) so a value can't inject extra email headers.
export function headerSafe(value: unknown): string {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
}

// Returns the URL only if it is a plain http(s) URL, otherwise "". Not an allowlist: see #4.
export function httpUrlOrEmpty(value: unknown): string {
  try {
    const u = new URL(String(value ?? ""));
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : "";
  } catch {
    return "";
  }
}
