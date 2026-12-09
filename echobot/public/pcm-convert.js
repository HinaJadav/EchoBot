// Used by the mic worklet (browser) and by the tests (Node). Plain JS so the browser can load it.

export const TARGET_RATE = 16000;
export const FRAME_SAMPLES = 320; // 20 ms at 16 kHz

// Float32 -1..1 → Int16. Clamp first: Int16Array wraps instead of clamping.
export function floatToInt16(x) {
  const clamped = Math.max(-1, Math.min(1, x));
  if (clamped < 0) {
    return Math.round(clamped * 32768);
  }
  return Math.round(clamped * 32767);
}

// Takes Float32 samples at any input rate, gives 320-sample Int16 frames at 16 kHz.
// Each output sample = average of the input samples in its slot. Averaging is a simple
// low-pass filter: it weakens pitches above 8 kHz that would otherwise fold back as noise.
export class FrameMaker {
  constructor(inputRate, onFrame) {
    this.inputRate = inputRate;
    this.onFrame = onFrame;
    this.sum = 0;
    this.count = 0;
    this.pos = 0;
    this.frame = new Int16Array(FRAME_SAMPLES);
    this.filled = 0;
  }

  push(samples) {
    for (let i = 0; i < samples.length; i++) {
      this.sum += samples[i];
      this.count += 1;
      // Whole numbers only: each input sample adds 16000, an output is due every inputRate.
      // (Adding a fractional ratio like 2.75625 drifts by rounding and drops samples.)
      this.pos += TARGET_RATE;
      if (this.pos >= this.inputRate) {
        this.addSample(this.sum / this.count);
        this.pos -= this.inputRate;
        this.sum = 0;
        this.count = 0;
      }
    }
  }

  addSample(value) {
    this.frame[this.filled] = floatToInt16(value);
    this.filled += 1;
    if (this.filled === FRAME_SAMPLES) {
      this.onFrame(this.frame);
      this.frame = new Int16Array(FRAME_SAMPLES); // the old one now belongs to onFrame
      this.filled = 0;
    }
  }
}
