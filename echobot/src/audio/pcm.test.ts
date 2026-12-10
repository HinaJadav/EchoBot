import { describe, it, expect } from "vitest";
import {
  bufferToInt16,
  concatPcm,
  FRAME_BYTES,
  PcmBytesJoiner,
} from "./pcm.js";

describe("bufferToInt16", () => {
  it("reads little-endian Int16 samples", () => {
    // 1 = [0x01, 0x00], -2 = [0xfe, 0xff] in little-endian
    const buf = Buffer.from([0x01, 0x00, 0xfe, 0xff]);
    expect(Array.from(bufferToInt16(buf))).toEqual([1, -2]);
  });

  it("works when the Buffer starts at an odd byteOffset", () => {
    const big = Buffer.from([0x99, 0x01, 0x00, 0xfe, 0xff]);
    const odd = big.subarray(1); // byteOffset 1: new Int16Array on it would throw
    expect(odd.byteOffset % 2).toBe(1);
    expect(Array.from(bufferToInt16(odd))).toEqual([1, -2]);
  });

  it("turns one 640-byte frame into 320 samples", () => {
    expect(bufferToInt16(Buffer.alloc(FRAME_BYTES)).length).toBe(320);
  });
});

describe("concatPcm", () => {
  it("joins parts in order", () => {
    const out = concatPcm([Int16Array.from([1, 2]), Int16Array.from([3])]);
    expect(Array.from(out)).toEqual([1, 2, 3]);
  });
});

describe("PcmBytesJoiner", () => {
  it("keeps a sample cut between two chunks whole", () => {
    // Samples 1 and -2 = bytes 01 00 fe ff, cut after 3 bytes (inside sample 2).
    const joiner = new PcmBytesJoiner();
    expect(Array.from(joiner.push(Buffer.from([0x01, 0x00, 0xfe])))).toEqual([
      1,
    ]);
    expect(Array.from(joiner.push(Buffer.from([0xff])))).toEqual([-2]);
  });

  it("returns nothing for a 1-byte chunk, then the full sample", () => {
    const joiner = new PcmBytesJoiner();
    expect(joiner.push(Buffer.from([0x01])).length).toBe(0);
    expect(Array.from(joiner.push(Buffer.from([0x00])))).toEqual([1]);
  });
});
