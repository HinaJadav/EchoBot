import { PcmPlayer } from "./pcm-play.js";

// Audio thread: plays the bot's 16 kHz PCM16 chunks. The page posts each chunk
// (ArrayBuffer) or the string "clear". Posts "drained" when the queue runs out.
class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.player = new PcmPlayer(sampleRate); // sampleRate: worklet global, e.g. 48000
    this.wasPlaying = false;
    this.port.onmessage = (event) => {
      if (event.data === "clear") {
        this.player.clear();
      } else {
        this.player.push(new Int16Array(event.data));
      }
    };
  }

  process(inputs, outputs) {
    this.player.fill(outputs[0][0]);
    const playing = this.player.isPlaying;
    if (this.wasPlaying && !playing) {
      this.port.postMessage("drained");
    }
    this.wasPlaying = playing;
    return true;
  }
}

registerProcessor("player-processor", PlayerProcessor);
