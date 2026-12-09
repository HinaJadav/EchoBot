// Every message on the socket is JSON with a string "type".
export type Message = { type: string; [key: string]: unknown };

// Returns the message, or null if the text is not a valid message.
export function parseMessage(text: string): Message | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  // Arrays are objects too, but a JSON array never has a "type" key, so the next check rejects them.
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.type !== "string") {
    return null;
  }
  return obj as Message;
}
