import { describe, it, expect } from "vitest";
import { floatToInt16, FrameMaker } from "../../public/pcm-convert.js";

// Collects every frame the FrameMaker gives out.
function run(inputRate: number, samples: Float32Array): Int16Array[] {
  const frames: Int16Array[] = [];
  const maker = new FrameMaker(inputRate, (frame: Int16Array) =>
    frames.push(frame),
  );
  maker.push(samples);
  return frames;
}

describe("floatToInt16", () => {
  it("maps -1..1 to the Int16 range", () => {
    expect(floatToInt16(0)).toBe(0);
    expect(floatToInt16(1)).toBe(32767);
    expect(floatToInt16(-1)).toBe(-32768);
  });

  it("clamps values outside -1..1 instead of wrapping", () => {
    expect(floatToInt16(1.5)).toBe(32767);
    expect(floatToInt16(-1.5)).toBe(-32768);
  });
});

describe("FrameMaker", () => {
  it("turns 20 ms at 48 kHz (960 samples) into one 320-sample frame", () => {
    const frames = run(48000, new Float32Array(960).fill(0.5));
    expect(frames.length).toBe(1);
    expect(frames[0].length).toBe(320);
    expect(frames[0][0]).toBe(floatToInt16(0.5));
  });

  it("handles a fractional ratio: 20 ms at 44.1 kHz (882 samples) is one frame", () => {
    expect(run(44100, new Float32Array(882)).length).toBe(1);
  });

  it("waits for a full frame: 959 samples at 48 kHz give no frame yet", () => {
    expect(run(48000, new Float32Array(959)).length).toBe(0);
  });

  it("averaging weakens a 24 kHz buzz (+1, -1, +1, ...) to a third", () => {
    const buzz = new Float32Array(960);
    for (let i = 0; i < buzz.length; i++) {
      buzz[i] = i % 2 === 0 ? 1 : -1;
    }
    const loudest = Math.max(...run(48000, buzz)[0].map(Math.abs));
    // A third of full scale. Negatives scale by 32768, so -1/3 → -10923.
    expect(loudest).toBeLessThanOrEqual(Math.ceil(32768 / 3));
  });
});
