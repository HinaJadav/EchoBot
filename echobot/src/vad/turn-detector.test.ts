import { describe, it, expect } from "vitest";
import {
  DEFAULT_TURN_OPTIONS,
  TurnDetector,
  type TurnEvent,
} from "./turn-detector.js";
import { UtteranceCollector } from "./utterance.js";

// Feeds probabilities (one per 32 ms chunk) and lists [chunkIndex, event] for each event.
function events(probs: number[]): [number, TurnEvent][] {
  const detector = new TurnDetector(DEFAULT_TURN_OPTIONS);
  const out: [number, TurnEvent][] = [];
  probs.forEach((p, i) => {
    const event = detector.update(p, 32);
    if (event !== null) {
      out.push([i, event]);
    }
  });
  return out;
}

function repeat(prob: number, chunks: number): number[] {
  return new Array(chunks).fill(prob);
}

describe("TurnDetector (200 ms min speech, 600 ms end silence, 32 ms chunks)", () => {
  it("starts after 7 speech chunks (224 ms) and ends after 19 silent chunks (608 ms)", () => {
    const probs = [...repeat(0.9, 20), ...repeat(0.1, 19)];
    expect(events(probs)).toEqual([
      [6, "speech_start"],
      [38, "speech_end"],
    ]);
  });

  it("ignores a cough: 6 speech chunks (192 ms) never start a turn", () => {
    expect(events([...repeat(0.9, 6), ...repeat(0.1, 30)])).toEqual([]);
  });

  it("two coughs with a gap don't add up to a turn (6 + 6 chunks)", () => {
    const probs = [...repeat(0.9, 6), ...repeat(0.1, 5), ...repeat(0.9, 6)];
    expect(events(probs)).toEqual([]);
  });

  it("a short pause (300 ms) inside a sentence does not end the turn", () => {
    const probs = [...repeat(0.9, 10), ...repeat(0.1, 9), ...repeat(0.9, 10)];
    expect(events(probs)).toEqual([[6, "speech_start"]]);
  });

  it("hysteresis: 0.4 keeps a turn going but cannot start one", () => {
    expect(events(repeat(0.4, 30))).toEqual([]); // below start 0.5
    const probs = [...repeat(0.9, 10), ...repeat(0.4, 30)]; // above end 0.35
    expect(events(probs)).toEqual([[6, "speech_start"]]);
  });
});

describe("TurnDetector.reset", () => {
  it("after reset mid-sentence, silence gives no speech_end and speech must start again", () => {
    const detector = new TurnDetector(DEFAULT_TURN_OPTIONS);
    for (let i = 0; i < 10; i++) {
      detector.update(0.9, 32); // speaking now
    }
    detector.reset();
    expect(detector.isSpeaking).toBe(false);
    for (let i = 0; i < 30; i++) {
      expect(detector.update(0.1, 32)).toBeNull();
    }
  });
});

describe("UtteranceCollector", () => {
  const chunk = (value: number) => new Int16Array(4).fill(value);

  it("keeps only the last N chunks before start, then everything until end", () => {
    const collector = new UtteranceCollector(2);
    collector.add(chunk(1));
    collector.add(chunk(2));
    collector.add(chunk(3)); // pre-roll is now [2, 3]: 1 was dropped
    collector.start();
    collector.add(chunk(4));
    const utterance = collector.end();
    expect(Array.from(utterance)).toEqual([2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]);
  });

  it("starts a fresh pre-roll after end", () => {
    const collector = new UtteranceCollector(1);
    collector.add(chunk(1));
    collector.start();
    collector.end();
    collector.add(chunk(7));
    collector.start();
    expect(Array.from(collector.end())).toEqual([7, 7, 7, 7]);
  });
});
