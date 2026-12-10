// Used by the player worklet (browser) and by the tests (Node). Plain JS so the browser can load it.

// Plays queued 16 kHz Int16 chunks at the speaker's rate (usually 48 kHz).
// Upsampling by linear interpolation: for each output sample, find where it falls
// between two input samples and blend them. 16k → 48k = 3 output samples per input.
export class PcmPlayer {
  constructor(outputRate) {
    this.step = 16000 / outputRate; // input samples to advance per output sample, e.g. 1/3
    this.queue = []; // Int16Array chunks waiting to play
    this.pos = 0; // read position (fractional) inside queue[0]
  }

  push(chunk) {
    if (chunk.length > 0) {
      this.queue.push(chunk);
    }
  }

  // Barge-in (Phase E): drop everything not yet played.
  clear() {
    this.queue = [];
    this.pos = 0;
  }

  get isPlaying() {
    return this.queue.length > 0;
  }

  // Fills `out` (Float32 -1..1). Silence when there is nothing to play.
  fill(out) {
    for (let i = 0; i < out.length; i++) {
      const cur = this.queue[0];
      if (cur === undefined) {
        out[i] = 0;
        continue;
      }
      const i0 = Math.floor(this.pos);
      const frac = this.pos - i0;
      // The next sample may be the first one of the next chunk: no click at chunk edges.
      let next = cur[i0];
      if (i0 + 1 < cur.length) {
        next = cur[i0 + 1];
      } else if (this.queue.length > 1) {
        next = this.queue[1][0];
      }
      out[i] = (cur[i0] * (1 - frac) + next * frac) / 32768;
      this.pos += this.step;
      if (this.pos >= cur.length) {
        this.pos -= cur.length;
        this.queue.shift();
      }
    }
  }
}
