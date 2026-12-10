// Shared by the HTTP adapters: turns a non-2xx response into an error that says
// which provider failed and why, so the log shows "STT failed: HTTP 403 ..." not "undefined".
export async function checkOk(res: Response, what: string): Promise<void> {
  if (res.ok) {
    return;
  }
  const body = await res.text();
  // Sarvam errors look like {"error":{"message":"...","code":"..."}}; show the short message.
  let detail = body.slice(0, 200);
  try {
    const json = JSON.parse(body) as { error?: { message?: string } };
    if (json.error?.message) {
      detail = json.error.message;
    }
  } catch {
    // not JSON: keep the raw text
  }
  throw new Error(`${what} failed: HTTP ${res.status} ${detail}`);
}

// Sarvam returns codes like "gu-IN". Anything outside our three languages becomes null.
export function toLang(code: unknown): "gu-IN" | "hi-IN" | "en-IN" | null {
  if (code === "gu-IN" || code === "hi-IN" || code === "en-IN") {
    return code;
  }
  return null;
}

// fetch() says only "fetch failed" when it can't connect; the reason (ECONNREFUSED,
// ENOTFOUND, timeout) hides in err.cause. Put it in the message the log shows.
export function errorText(err: unknown): string {
  const message = (err as Error).message;
  const cause = (err as { cause?: { code?: string } }).cause;
  if (cause?.code) {
    return `${message} (${cause.code})`;
  }
  return message;
}

// Same host, WebSocket scheme: http://localhost:9999 → ws://localhost:9999,
// https://api.sarvam.ai → wss://api.sarvam.ai. One base URL setting serves REST and streams.
export function toWsUrl(baseUrl: string): string {
  if (baseUrl.startsWith("https://")) {
    return "wss://" + baseUrl.slice("https://".length);
  }
  if (baseUrl.startsWith("http://")) {
    return "ws://" + baseUrl.slice("http://".length);
  }
  throw new Error(
    `base URL must start with http:// or https://, got ${baseUrl}`,
  );
}
