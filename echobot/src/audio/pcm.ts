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

// Joins pieces of audio into one array (e.g. a reply's chunks, to save one WAV).
export function concatPcm(parts: Int16Array[]): Int16Array {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const out = new Int16Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// Raw PCM16 that streams in network chunks: a chunk can end in the middle of a
// sample (odd byte count). Reading it as-is drops that byte and shifts every later
// sample by one byte = loud static. So the odd byte waits for the next chunk.
export class PcmBytesJoiner {
  private carry: Buffer = Buffer.alloc(0); // 0 or 1 byte left from the last chunk

  push(bytes: Buffer): Int16Array {
    const all = Buffer.concat([this.carry, bytes]);
    const even = all.length - (all.length % 2);
    // Buffer.from copies: the carried byte must not point into a reused buffer.
    this.carry = Buffer.from(all.subarray(even));
    return bufferToInt16(all.subarray(0, even));
  }
}
