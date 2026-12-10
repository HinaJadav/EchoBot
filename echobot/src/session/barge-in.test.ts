import { describe, expect, it } from "vitest";
import {
  BARGE_IN_MS,
  BargeInGuard,
  heardText,
  PlaybackClock,
  type SpokenPart,
} from "./barge-in.js";

describe("PlaybackClock", () => {
  it("plays chunks sent together back to back (16000 samples = 1000 ms)", () => {
    const clock = new PlaybackClock();
    expect(clock.add(16000, 100)).toEqual({ startMs: 100, endMs: 1100 });
    // Sent at 150 ms, but the browser is still playing the first chunk.
    expect(clock.add(8000, 150)).toEqual({ startMs: 1100, endMs: 1600 });
  });

  it("starts at once when the browser has gone quiet", () => {
    const clock = new PlaybackClock();
    clock.add(1600, 0); // ends at 100 ms
    expect(clock.add(1600, 5000)).toEqual({ startMs: 5000, endMs: 5100 });
  });

  it("clear(): the next chunk plays straight away", () => {
    const clock = new PlaybackClock();
    clock.add(160000, 0); // 10 s queued
    clock.clear(2000);
    expect(clock.endsAtMs).toBe(2000);
    expect(clock.add(1600, 2000).startMs).toBe(2000);
  });
});

describe("heardText", () => {
  const parts: SpokenPart[] = [
    { text: "We open at ten.", startMs: 0, endMs: 1000 },
    { text: "We close at eight in the evening.", startMs: 1000, endMs: 3000 },
  ];

  it("keeps whole sentences that finished playing", () => {
    expect(heardText(parts, 1000)).toBe("We open at ten.");
  });

  it("cuts the sentence that was playing by time: half played → half the words", () => {
    // 2000 ms = half of sentence 2 (7 words → floor(3.5) = 3).
    expect(heardText(parts, 2000)).toBe("We open at ten. We close at");
  });

  it("everything played → the whole reply", () => {
    expect(heardText(parts, 9999)).toBe(
      "We open at ten. We close at eight in the evening.",
    );
  });

  it("stopped before the first word ended → nothing heard", () => {
    expect(heardText(parts, 100)).toBe(""); // 10% of 4 words = 0 words
    expect(heardText([], 500)).toBe("");
  });
});

describe("BargeInGuard", () => {
  const CHUNK = 32; // ms, one Silero chunk

  // Feeds probabilities; returns the chunk number (1-based) that barged in, or 0.
  function firesAt(guard: BargeInGuard, probs: number[]): number {
    for (let i = 0; i < probs.length; i++) {
      if (guard.update(probs[i], CHUNK)) {
        return i + 1;
      }
    }
    return 0;
  }

  it("a cough (~200 ms of sound over the bot) does not stop it", () => {
    const guard = new BargeInGuard(0.5);
    expect(firesAt(guard, [0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.1, 0.1])).toBe(0);
  });

  it("real speech stops it after BARGE_IN_MS of voice", () => {
    const guard = new BargeInGuard(0.5);
    const words = new Array<number>(20).fill(0.9);
    expect(firesAt(guard, words)).toBe(Math.ceil(BARGE_IN_MS / CHUNK)); // 10th chunk
  });

  it("silent chunks between words don't count", () => {
    const guard = new BargeInGuard(0.5);
    // voice, pause, voice...: 10 voiced chunks needed, spread over 19.
    const choppy: number[] = [];
    for (let i = 0; i < 10; i++) {
      choppy.push(0.9, 0.2);
    }
    expect(firesAt(guard, choppy)).toBe(19);
  });

  it("reset() between two coughs: they don't add up", () => {
    const guard = new BargeInGuard(0.5);
    const cough = [0.9, 0.9, 0.9, 0.9, 0.9, 0.9]; // 192 ms
    expect(firesAt(guard, cough)).toBe(0);
    guard.reset(); // the caller went quiet: overlap over
    expect(firesAt(guard, cough)).toBe(0);
  });
});
