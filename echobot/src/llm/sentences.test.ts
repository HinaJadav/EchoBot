import { describe, expect, it } from "vitest";
import { SentenceSplitter } from "./sentences.js";

// Feeds the text in small pieces, like an LLM stream, and collects every sentence.
function split(pieces: string[]): string[] {
  const splitter = new SentenceSplitter();
  const out: string[] = [];
  for (const piece of pieces) {
    out.push(...splitter.push(piece));
  }
  const rest = splitter.flush();
  if (rest !== null) {
    out.push(rest);
  }
  return out;
}

describe("SentenceSplitter", () => {
  it("gives sentence 1 as soon as it is complete", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("We are open")).toEqual([]);
    expect(splitter.push(" from 10 to 1. We")).toEqual([
      "We are open from 10 to 1.",
    ]);
    expect(splitter.flush()).toBe("We");
  });

  it("waits for the char after the mark (the stream may stop right at the dot)", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("The fee is 500 rupees.")).toEqual([]);
    expect(splitter.push(" Ok")).toEqual(["The fee is 500 rupees."]);
  });

  it("does not split numbers, short replies or titles", () => {
    expect(
      split(["The fee is 2.5 thousand today. ", "Bye now, see you."]),
    ).toEqual(["The fee is 2.5 thousand today.", "Bye now, see you."]);
    expect(split(["Yes. We open at 10 tomorrow."])).toEqual([
      "Yes. We open at 10 tomorrow.",
    ]);
    expect(split(["Please meet Dr. Mehta at 5 pm today."])).toEqual([
      "Please meet Dr. Mehta at 5 pm today.",
    ]);
  });

  it("splits Hindi on the danda and keeps ? and !", () => {
    expect(split(["क्लिनिक सुबह 10 बजे खुलता है। ", "क्या आप आना चाहेंगे?"])).toEqual([
      "क्लिनिक सुबह 10 बजे खुलता है।",
      "क्या आप आना चाहेंगे?",
    ]);
    expect(split(["Thank you very much! See you on Monday?"])).toEqual([
      "Thank you very much!",
      "See you on Monday?",
    ]);
  });

  it("flush returns null when nothing is left", () => {
    const splitter = new SentenceSplitter();
    expect(splitter.push("Hello, how are you? ")).toEqual([
      "Hello, how are you?",
    ]);
    expect(splitter.flush()).toBe(null);
  });
});
