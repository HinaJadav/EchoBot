import { FrameMaker } from "./pcm-convert.js";

// Runs on the browser's audio thread. process() is called with 128 samples at a time
// (2.7 ms at 48 kHz), so it must be fast: no network, no DOM here.
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // sampleRate is a global in the worklet: the AudioContext rate, usually 48000.
    this.maker = new FrameMaker(sampleRate, (frame) => {
      // Transfer (not copy) the bytes to the page thread, which sends them on the socket.
      this.port.postMessage(frame.buffer, [frame.buffer]);
    });
  }

  process(inputs) {
    const channel = inputs[0][0]; // first input, first channel (mono)
    if (channel) {
      this.maker.push(channel);
    }
    return true; // false would stop this processor for good
  }
}

registerProcessor("mic-processor", MicProcessor);
