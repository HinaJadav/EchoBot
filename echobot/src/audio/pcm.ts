// Inside the pipeline: PCM16, mono, 16 kHz. One frame = 20 ms.
export const SAMPLE_RATE = 16000;
export const FRAME_SAMPLES = 320; // 16000 × 0.020
export const FRAME_BYTES = FRAME_SAMPLES * 2; // 2 bytes per Int16 sample

// Int16Array needs an even byteOffset, but Node's pooled Buffers can start at an odd one.
// So copy the bytes into a fresh buffer (offset 0) first.
export function bufferToInt16(buf: Buffer): Int16Array {
  const copy = new Uint8Array(buf.length);
  copy.set(buf);
  return new Int16Array(copy.buffer, 0, Math.floor(buf.length / 2));
}
