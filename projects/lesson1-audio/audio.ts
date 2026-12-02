import { writeFileSync } from "fs";

// ---------- Frame maths ----------
export function frameSamples(sampleRate: number, ms: number): number {
  return (sampleRate * ms) / 1000;
}
export function frameBytes(sampleRate: number, ms: number, bytesPerSample: number): number {
  return frameSamples(sampleRate, ms) * bytesPerSample;
}

// ---------- Buffer <-> Int16Array ----------
export function bufferToInt16(buf: Buffer): Int16Array {
  const copy = new Uint8Array(buf); // fresh memory that starts at offset 0 (always even)
  return new Int16Array(copy.buffer, 0, copy.length >> 1);
}
export function int16ToBuffer(samples: Int16Array): Buffer {
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
}

// ---------- Float32 <-> Int16 ----------
export function floatToInt16(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}
export function int16ToFloat(s: Int16Array): Float32Array {
  return Float32Array.from(s, (v) => v / 32768);
}

// ---------- Resampling ----------
export function resampleLinear(input: Int16Array, fromRate: number, toRate: number): Int16Array {
  const ratio = fromRate / toRate;
  const outLength = Math.floor(input.length / ratio);
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = pos - i0;
    out[i] = Math.round(input[i0] * (1 - frac) + input[i1] * frac);
  }
  return out;
}

// ---------- WAV ----------
export function wavBytes(samples: Int16Array, sampleRate: number): Buffer {
  const dataSize = samples.length * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, int16ToBuffer(samples)]);
}
export function writeWav(path: string, samples: Int16Array, sampleRate: number) {
  writeFileSync(path, wavBytes(samples, sampleRate));
}

// ---------- μ-law ----------
const BIAS = 0x84;
const CLIP = 32635;
export function mulawEncodeSample(sample: number): number {
  const sign = (sample >> 8) & 0x80;
  if (sign) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; exponent--, mask >>= 1) {}
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}
export function mulawDecodeSample(byte: number): number {
  const u = ~byte & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = ((mantissa << 3) + BIAS) << exponent;
  sample -= BIAS;
  return sign ? -sample : sample;
}
export function mulawToPcm16(mulaw: Buffer): Int16Array {
  const out = new Int16Array(mulaw.length);
  for (let i = 0; i < mulaw.length; i++) out[i] = mulawDecodeSample(mulaw[i]);
  return out;
}
export function pcm16ToMulaw(pcm: Int16Array): Buffer {
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = mulawEncodeSample(pcm[i]);
  return out;
}

// ---------- Helpers ----------
export function sine(freq: number, seconds: number, sampleRate: number, volume = 0.5): Int16Array {
  const out = new Int16Array(Math.round(sampleRate * seconds));
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * volume * 32767);
  }
  return out;
}
export function rms(frame: Int16Array): number {
  let sum = 0;
  for (const s of frame) sum += s * s;
  return Math.sqrt(sum / frame.length);
}
