// mic-processor.js: runs on the browser's audio thread
// Input:  Float32 samples (-1..1) at the AudioContext's rate (usually 48000)
// Output: Int16 PCM chunks of 320 samples (20 ms at 16 kHz), posted to the main thread
class MicProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ratio = sampleRate / options.processorOptions.targetRate; // e.g. 48000/16000 = 3
    this.pos = 0;                      // where the next output sample falls in the current block
    this.chunk = new Int16Array(320);  // 20 ms at 16 kHz
    this.n = 0;                        // how many samples are in `chunk` so far
  }

  process(inputs) {
    const input = inputs[0][0];        // first input, first channel (mono)
    if (!input) return true;           // no data yet; keep running

    while (this.pos < input.length) {
      // average the input samples that this one output sample covers (simple low-pass)
      const start = Math.floor(this.pos);
      const end = Math.min(Math.floor(this.pos + this.ratio), input.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += input[i];
      const s = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));

      this.chunk[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === 320) {
        this.port.postMessage(this.chunk.buffer, [this.chunk.buffer]); // transfer, no copy
        this.chunk = new Int16Array(320);
        this.n = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= input.length;          // carry the leftover position into the next block
    return true;                       // keep the processor alive
  }
}
registerProcessor("mic-processor", MicProcessor);
