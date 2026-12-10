import { describe, expect, it } from "vitest";
import { latencySummary, percentile, TurnTimer } from "./latency.js";

describe("percentile (nearest rank)", () => {
  it("median of an even count is the lower middle value", () => {
    expect(percentile([40, 10, 30, 20], 50)).toBe(20);
  });

  it("p95 of 20 values is the 19th smallest, not the max", () => {
    const values: number[] = [];
    for (let i = 1; i <= 20; i++) {
      values.push(i * 10);
    }
    expect(percentile(values, 95)).toBe(190);
  });

  it("one value is its own median and p95", () => {
    expect(percentile([7], 50)).toBe(7);
    expect(percentile([7], 95)).toBe(7);
  });

  it("does not reorder the caller's array", () => {
    const values = [3, 1, 2];
    percentile(values, 50);
    expect(values).toEqual([3, 1, 2]);
  });

  it("throws on no values instead of returning undefined", () => {
    expect(() => percentile([], 50)).toThrow("no values");
  });
});

describe("TurnTimer", () => {
  it("splits a turn into steps that add up to voice-to-voice", () => {
    const timer = new TurnTimer(1000, 608);
    timer.mark("turnStart", 1000);
    timer.mark("transcript", 1150);
    timer.mark("firstSentence", 1450);
    timer.mark("firstAudio", 1530);
    expect(timer.result()).toEqual({
      endSilence: 608,
      wait: 0,
      stt: 150,
      llm: 300,
      tts: 80,
      voiceToVoice: 1138,
    });
  });

  it("keeps only the first mark: sentence 2 does not move firstSentence", () => {
    const timer = new TurnTimer(0, 600);
    timer.mark("turnStart", 0);
    timer.mark("transcript", 100);
    timer.mark("firstSentence", 200);
    timer.mark("firstSentence", 900);
    timer.mark("firstAudio", 250);
    expect(timer.result()?.llm).toBe(100);
  });

  it("a turn with no audio (empty STT, error) has no result", () => {
    const timer = new TurnTimer(0, 600);
    timer.mark("transcript", 100);
    expect(timer.result()).toBeNull();
  });

  it("time queued behind the previous turn is wait, not stt (real call: 'stt 6976')", () => {
    const timer = new TurnTimer(0, 608);
    timer.mark("turnStart", 6900); // previous reply was still playing
    timer.mark("transcript", 6900); // stream transcript was already there
    timer.mark("firstSentence", 7035);
    timer.mark("firstAudio", 7264);
    expect(timer.result()).toMatchObject({ wait: 6900, stt: 0 });
  });
});

describe("latencySummary", () => {
  it("prints median and p95 per step", () => {
    const turns = [
      {
        endSilence: 608,
        wait: 0,
        stt: 100,
        llm: 300,
        tts: 50,
        voiceToVoice: 1058,
      },
      {
        endSilence: 608,
        wait: 0,
        stt: 200,
        llm: 500,
        tts: 70,
        voiceToVoice: 1378,
      },
    ];
    const lines = latencySummary(turns);
    expect(lines[0]).toBe("latency over 2 turns (ms):");
    expect(lines).toContain("  stt             100    200");
    expect(lines).toContain("  voiceToVoice   1058   1378");
  });

  it("says so when no turn completed", () => {
    expect(latencySummary([])).toEqual(["latency: no complete turns"]);
  });
});
