import { test } from "node:test";
import assert from "node:assert/strict";
import {
  frameSamples, frameBytes, bufferToInt16, int16ToBuffer,
  mulawEncodeSample, mulawDecodeSample, mulawToPcm16, pcm16ToMulaw,
  resampleLinear, sine, wavBytes,
} from "./audio";

test("frame maths", () => {
  assert.equal(frameSamples(8000, 20), 160);
  assert.equal(frameSamples(16000, 20), 320);
  assert.equal(frameBytes(8000, 20, 1), 160);  // μ-law
  assert.equal(frameBytes(8000, 20, 2), 320);  // PCM16 8k
  assert.equal(frameBytes(16000, 20, 2), 640); // PCM16 16k
});

test("Buffer <-> Int16Array is little-endian", () => {
  const buf = Buffer.from([0xe8, 0x03, 0xff, 0xff]);
  assert.deepEqual(Array.from(bufferToInt16(buf)), [1000, -1]);
  assert.deepEqual([...int16ToBuffer(new Int16Array([1000, -1]))], [0xe8, 0x03, 0xff, 0xff]);
  // odd byteOffset must not throw
  const odd = Buffer.from([0, 0xe8, 0x03]).subarray(1);
  assert.deepEqual(Array.from(bufferToInt16(odd)), [1000]);
});

test("μ-law: silence is 0xFF", () => {
  assert.equal(mulawEncodeSample(0), 0xff);
  assert.equal(mulawDecodeSample(0xff), 0);
});

test("μ-law: worked examples from the lesson", () => {
  assert.equal(mulawEncodeSample(1000), 0xce);
  assert.equal(mulawDecodeSample(0xce), 988);
  assert.equal(mulawDecodeSample(mulawEncodeSample(10)), 8);
  assert.equal(mulawDecodeSample(mulawEncodeSample(20000)), 19836);
});

test("μ-law round trip error < 2% of full scale", () => {
  for (let s = -32000; s <= 32000; s += 7) {
    const back = mulawDecodeSample(mulawEncodeSample(s));
    assert.ok(Math.abs(back - s) < 0.02 * 32768, `sample ${s} -> ${back}`);
  }
  const tone = sine(440, 0.1, 8000);
  const back = mulawToPcm16(pcm16ToMulaw(tone));
  assert.equal(back.length, tone.length);
});

test("resample 8k -> 16k -> 8k keeps length and values", () => {
  const original = sine(300, 0.5, 8000);
  const up = resampleLinear(original, 8000, 16000);
  assert.equal(up.length, original.length * 2);
  const down = resampleLinear(up, 16000, 8000);
  assert.deepEqual(Array.from(down), Array.from(original));
});

test("resample walk-through example", () => {
  const out = resampleLinear(new Int16Array([0, 100, 200]), 8000, 16000);
  assert.deepEqual(Array.from(out), [0, 50, 100, 150, 200, 200]);
});

test("WAV header", () => {
  const wav = wavBytes(new Int16Array(16000), 16000);
  assert.equal(wav.length, 44 + 32000);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), 32000);
});
