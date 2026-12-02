// player-processor.js: plays 16 kHz PCM16 chunks from the server, at the AudioContext's rate.
// "clear" empties the queue instantly (barge-in). Posts "drained" when everything has played.
class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];            // Int16Array chunks waiting to play
    this.pos = 0;               // read position (in 16 kHz samples) inside queue[0]
    this.step = 16000 / sampleRate; // e.g. 1/3: each output sample advances 1/3 of an input sample
    this.playing = false;
    this.port.onmessage = (e) => {
      if (e.data === "clear") { this.queue = []; this.pos = 0; return; }
      this.queue.push(new Int16Array(e.data));
    };
  }

  process(inputs, outputs) {
    const out = outputs[0][0];
    for (let i = 0; i < out.length; i++) {
      const cur = this.queue[0];
      if (!cur) { out[i] = 0; continue; }                 // nothing to play: silence
      const i0 = Math.floor(this.pos);
      const next = i0 + 1 < cur.length ? cur[i0 + 1] : (this.queue[1]?.[0] ?? cur[i0]);
      const frac = this.pos - i0;
      out[i] = (cur[i0] * (1 - frac) + next * frac) / 32768; // linear upsampling (Lesson 1)
      this.pos += this.step;
      if (this.pos >= cur.length) { this.pos -= cur.length; this.queue.shift(); }
    }
    const hasAudio = this.queue.length > 0;
    if (this.playing && !hasAudio) this.port.postMessage("drained");
    this.playing = hasAudio;
    return true;
  }
}
registerProcessor("player-processor", PlayerProcessor);
