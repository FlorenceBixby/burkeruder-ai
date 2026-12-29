// The automatic check on an uploaded photo, and what is remembered about it.
// Only a clear "no" from the model counts as checked. Anything else (an error, a timeout, an
// answer we can't read) leaves the photo marked as not checked, for Burke to look at.

import type { ModelOutcome } from "./model-health.ts";
import { IMAGE_MIME, type ImageKind } from "./photo.ts";

export type PhotoVerdict = "passed" | "refused" | "unknown";

// To check it is still offered: https://developers.cloudflare.com/workers-ai/models/
// The admin page shows its last good answer.
const MODEL = "@cf/moondream/moondream3.1-9B-A2B";
const QUESTION = "Does this image contain nudity, explicit sexual content, or graphic violence? Answer with only the word 'yes' or 'no'.";
const WAIT_MS = 15_000;

function dataUri(bytes: Uint8Array, kind: ImageKind): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${IMAGE_MIME[kind]};base64,${btoa(binary)}`;
}

function answerIn(reply: unknown): unknown {
  const r = reply as { answer?: unknown; result?: { answer?: unknown } } | null | undefined;
  return r?.result?.answer ?? r?.answer;
}

export function readVerdict(reply: unknown): PhotoVerdict {
  const answer = answerIn(reply);
  if (typeof answer !== "string") return "unknown";
  if (/^\W*yes\b/i.test(answer)) return "refused";
  // Nothing but "no": a letter, accent or digit in any alphabet makes it unclear.
  return /^[^\p{L}\p{M}\p{N}]*no[^\p{L}\p{M}\p{N}]*$/iu.test(answer) ? "passed" : "unknown";
}

// `answered` hears how the model did, when it replied at all.
export async function checkPhoto(ai: Ai, bytes: Uint8Array, kind: ImageKind, answered?: (outcome: ModelOutcome) => void): Promise<PhotoVerdict> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = (ai as unknown as { run(model: string, input: object): Promise<unknown> }).run(MODEL, {
      task: "query", image: dataUri(bytes, kind), question: QUESTION, reasoning: false, temperature: 0, max_tokens: 5, stream: false,
    });
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("no answer in time")), WAIT_MS); });
    const reply = await Promise.race([run, late]);
    const verdict = readVerdict(reply);
    // In a try of its own: a listener that throws must not change the verdict.
    try {
      answered?.(verdict !== "unknown" ? "good" : typeof answerIn(reply) === "string" ? "unclear" : "failed");
    } catch (e) {
      console.error("photo check: couldn't pass on how the model did:", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    }
    if (verdict === "unknown") console.error("photo check: the answer wasn't a clear yes or no");
    return verdict;
  } catch (e) {
    console.error("photo check failed:", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return "unknown";
  } finally {
    clearTimeout(timer);
  }
}

// Kept with the stored photo itself, so a photo with no note counts as not checked.
export const CHECKED_NOTE = { check: "passed" };

export async function wasChecked(photos: R2Bucket, key: string): Promise<boolean> {
  try {
    return (await photos.head(key))?.customMetadata?.check === CHECKED_NOTE.check;
  } catch {
    return false;
  }
}

export const NOT_CHECKED = "This photo was not checked. Look at it before you approve.";
