import { describe, it, expect } from "vitest";
import { decodeWav, encodeWav } from "./wav.js";

describe("decodeWav", () => {
  it("reads back what encodeWav wrote", () => {
    const samples = Int16Array.from([0, 1000, -1000, 32767, -32768]);
    const back = decodeWav(encodeWav(samples, 16000));
    expect(back.sampleRate).toBe(16000);
    expect(Array.from(back.samples)).toEqual([0, 1000, -1000, 32767, -32768]);
  });

  it("skips an extra chunk before data (header is not always 44 bytes)", () => {
    const plain = encodeWav(Int16Array.from([7, -7]), 22050);
    // Insert a 4-byte "LIST" chunk between fmt (ends at 36) and data.
    const list = Buffer.alloc(12);
    list.write("LIST", 0, "ascii");
    list.writeUInt32LE(4, 4);
    const wav = Buffer.concat([
      plain.subarray(0, 36),
      list,
      plain.subarray(36),
    ]);
    const back = decodeWav(wav);
    expect(back.sampleRate).toBe(22050);
    expect(Array.from(back.samples)).toEqual([7, -7]);
  });

  it("rejects bytes that are not a WAV", () => {
    expect(() => decodeWav(Buffer.from("hello world, not audio"))).toThrow(
      "RIFF",
    );
  });

  it("rejects stereo", () => {
    const wav = encodeWav(Int16Array.from([1, 2]), 16000);
    wav.writeUInt16LE(2, 22);
    expect(() => decodeWav(wav)).toThrow("mono");
  });
});
