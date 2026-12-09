import { describe, it, expect } from "vitest";
import { encodeWav } from "./wav.js";

describe("encodeWav", () => {
  const samples = Int16Array.from([0, 1000, -1000, 32767, -32768]);
  const wav = encodeWav(samples, 16000);

  it("is a 44-byte header plus 2 bytes per sample", () => {
    expect(wav.length).toBe(44 + 5 * 2);
  });

  it("writes the header a player needs", () => {
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(16000); // sample rate
    expect(wav.readUInt32LE(28)).toBe(32000); // bytes per second
    expect(wav.readUInt16LE(34)).toBe(16); // bits
    expect(wav.toString("ascii", 36, 40)).toBe("data");
    expect(wav.readUInt32LE(40)).toBe(10); // data bytes
  });

  it("stores the samples unchanged, including the extremes", () => {
    const back = [];
    for (let i = 0; i < samples.length; i++) {
      back.push(wav.readInt16LE(44 + i * 2));
    }
    expect(back).toEqual([0, 1000, -1000, 32767, -32768]);
  });
});
