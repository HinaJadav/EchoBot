// Step 19: a public demo link spends our Sarvam key, so calls are guarded.
// Pure: no sockets, no timers, so every rule has a test.

export type LimitReason = "code" | "time" | "turns";

// WebSocket close codes 4000-4999 are ours to define; the page reads them.
export const CLOSE_CODES: Record<LimitReason, number> = {
  code: 4001,
  time: 4002,
  turns: 4003,
};

// What the caller sees when the call is ended for them.
export const LIMIT_TEXT: Record<LimitReason, string> = {
  code: "Wrong or missing demo code.",
  time: "Demo calls are limited in length. Start a new call to go on.",
  turns: "Demo calls are limited in turns. Start a new call to go on.",
};

// The page connects to ws://host/?code=abc. req.url is then "/?code=abc".
export function codeFromUrl(url: string | undefined): string | null {
  if (url === undefined) {
    return null;
  }
  // A base is needed only because req.url has no host; its value doesn't matter.
  const parsed = new URL(url, "http://localhost");
  return parsed.searchParams.get("code");
}

// "/?code=abc" → "/". The page lookup must ignore the query, or a shared link gives 404.
export function pathFromUrl(url: string | undefined): string {
  if (url === undefined) {
    return "";
  }
  return url.split("?")[0];
}

// No DEMO_CODE set = open (local use). Otherwise the code must match exactly.
export function codeAllowed(
  expected: string | null,
  url: string | undefined,
): boolean {
  if (expected === null) {
    return true;
  }
  return codeFromUrl(url) === expected;
}
