import { describe, it, expect } from "vitest";
import { Rechunker } from "./rechunker.js";
import { rms } from "./energy.js";

// A 320-sample frame where every sample is its position in the whole stream (to check order).
function frameAt(frameIndex: number): Int16Array {
  const frame = new Int16Array(320);
  for (let i = 0; i < 320; i++) {
    frame[i] = frameIndex * 320 + i;
  }
  return frame;
}

describe("Rechunker 320 → 512", () => {
  it("gives nothing until 512 samples have arrived", () => {
    const r = new Rechunker(512);
    expect(r.push(frameAt(0)).length).toBe(0); // 320 buffered
    expect(r.push(frameAt(1)).length).toBe(1); // 640 → one chunk, 128 left
  });

  it("8 frames (2560 samples) give exactly 5 chunks, in order, nothing lost", () => {
    const r = new Rechunker(512);
    const chunks: Int16Array[] = [];
    for (let f = 0; f < 8; f++) {
      chunks.push(...r.push(frameAt(f)));
    }
    expect(chunks.length).toBe(5);
    expect(chunks[1][0]).toBe(512); // second chunk starts at sample 512
    expect(chunks[4][511]).toBe(2559); // last sample of the stream
  });
});

describe("rms", () => {
  it("is 0 for silence and for an empty chunk", () => {
    expect(rms(new Int16Array(512))).toBe(0);
    expect(rms(new Int16Array(0))).toBe(0);
  });

  it("equals the level of a constant signal, sign ignored", () => {
    expect(rms(Int16Array.from([1000, -1000, 1000, -1000]))).toBe(1000);
  });
});
