// Reading submitted forms: a ceiling on the request, and a length for every text field.

import { readCapped } from "./photo.ts";

// Longest text accepted per field, in characters.
export const MAX_TEXT = {
  name: 100,
  role: 60,
  bio: 500,
  site_url: 300,
  social: 200,
  email: 254,
  author: 80,
  message: 500,
  logTitle: 200,
  logBody: 20000,
} as const;

export const MAX_JSON_BYTES = 64 * 1024;

// The parsed JSON object, or null when it is missing, too big, broken or not an object.
export async function readJson(request: Request, maxBytes: number = MAX_JSON_BYTES): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const bytes = await readCapped(request.body, maxBytes);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// A trimmed string; anything that isn't text counts as empty. Forms send line breaks as
// two characters, so they are folded into one before anything is counted.
export function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "";
}

// A sentence for the visitor about the first field that is too long, or null.
export function tooLong(fields: Array<[label: string, value: string, max: number]>): string | null {
  for (const [label, value, max] of fields) {
    if (value.length > max) return `${label} is too long. Please keep it to ${max} characters.`;
  }
  return null;
}
