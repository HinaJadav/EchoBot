import { describe, it, expect } from "vitest";
import { bufferToInt16, FRAME_BYTES } from "./pcm.js";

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
