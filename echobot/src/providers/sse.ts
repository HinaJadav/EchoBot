// Server-sent events (SSE), as streaming LLM APIs send them:
//   data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n
//   data: [DONE]\n\n
// The network cuts this stream anywhere: in the middle of a line, even in the middle
// of one UTF-8 character (Gujarati and Hindi letters are 3 bytes). This class glues
// the pieces back together and hands out whole "data:" payloads only.
export class SseReader {
  // stream: true = keep the first bytes of a cut character until the rest arrives.
  private readonly decoder = new TextDecoder();
  private partial = ""; // text after the last "\n": a line that isn't complete yet

  // Bytes in, complete data payloads out (often zero, sometimes several).
  push(bytes: Uint8Array): string[] {
    this.partial += this.decoder.decode(bytes, { stream: true });
    const lines = this.partial.split("\n");
    // The last piece has no "\n" after it yet: keep it for the next push.
    this.partial = lines.pop() ?? "";
    const payloads: string[] = [];
    for (const raw of lines) {
      const line = raw.trimEnd(); // some servers end lines with "\r\n"
      if (line.startsWith("data:")) {
        payloads.push(line.slice("data:".length).trim());
      }
      // Blank lines (event separators) and ": comments" carry no data: skipped.
    }
    return payloads;
  }
}
