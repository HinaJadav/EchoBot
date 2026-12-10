// Cuts the LLM's streamed text into sentences, so TTS can start on sentence 1
// while the LLM is still writing sentence 2.
//
//   push("We are open") → []
//   push(" 10 to 1. We") → ["We are open 10 to 1."]
//   flush()             → "We"
//
// A sentence ends at . ! ? or । (Hindi danda) followed by a space. Rules that keep
// it from cutting too early:
//   - the end mark must be followed by whitespace: "2.5" and "10.30" stay whole
//   - a "sentence" shorter than MIN_CHARS waits for more text: "Yes." joins the next one
//   - "Dr." / "a.m." are not sentence ends
const END_MARKS = [".", "!", "?", "।"];
export const MIN_CHARS = 12;
const ABBREVIATIONS = ["dr.", "mr.", "mrs.", "ms.", "st.", "a.m.", "p.m."];

function endsWithAbbreviation(sentence: string): boolean {
  const lower = sentence.toLowerCase();
  for (const abbr of ABBREVIATIONS) {
    if (lower === abbr || lower.endsWith(` ${abbr}`)) {
      return true;
    }
  }
  return false;
}

export class SentenceSplitter {
  private buffer = "";

  // Text in, finished sentences out.
  push(text: string): string[] {
    this.buffer += text;
    const sentences: string[] = [];
    let start = 0;
    // Stop one char early: we need the char *after* the end mark to decide.
    for (let i = 0; i < this.buffer.length - 1; i++) {
      if (!END_MARKS.includes(this.buffer[i])) {
        continue;
      }
      if (!/\s/.test(this.buffer[i + 1])) {
        continue;
      }
      const sentence = this.buffer.slice(start, i + 1).trim();
      if (sentence.length < MIN_CHARS || endsWithAbbreviation(sentence)) {
        continue;
      }
      sentences.push(sentence);
      start = i + 1;
    }
    this.buffer = this.buffer.slice(start);
    return sentences;
  }

  // The LLM is done: whatever is left is the last sentence (or null if nothing).
  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = "";
    if (rest === "") {
      return null;
    }
    return rest;
  }
}
