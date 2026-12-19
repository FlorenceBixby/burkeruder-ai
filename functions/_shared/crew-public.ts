import { publicPhotoKey } from "./photo.ts";

// The ONLY crew fields that may leave the server through a public endpoint.
// `email` is deliberately absent: it is collected so the captain can contact
// applicants, and must never be returned to the public.
export const PUBLIC_CREW_FIELDS = [
  "id",
  "name",
  "role",
  "site_url",
  "photo_key",
  "bio",
  "twitter",
  "github",
  "linkedin",
  "discord",
  "instagram",
  "position",
  "created_at",
] as const;

export type PublicCrewField = (typeof PUBLIC_CREW_FIELDS)[number];

export const PUBLIC_CREW_SELECT = PUBLIC_CREW_FIELDS.join(", ");

// Defence in depth: even if a query is later widened, only whitelisted keys are returned.
export function toPublicCrew(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of PUBLIC_CREW_FIELDS) {
    if (key in row) out[key] = row[key];
  }
  // Never hand the public an arbitrary external image URL.
  if ("photo_key" in out) out.photo_key = publicPhotoKey(out.photo_key);
  return out;
}
