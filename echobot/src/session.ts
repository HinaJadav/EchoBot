// session.ts (Step 1): one CallSession per WebSocket = everything about one call.
// Step 1 job: collect the caller's audio and save it as out-<id>.wav when the call ends.
import { bufferToInt16, writeWav } from "./audio";

const SAMPLE_RATE = 16000; // inside our pipeline: Int16, 16 kHz, mono (CLAUDE.md audio rules)

export class CallSession {
  private frames: Int16Array[] = [];  // every 20 ms frame received so far
  private samples = 0;                // total samples received
  private started = Date.now();       // to compare audio time with real time

  constructor(private id: number) {}

  // A binary WebSocket message = one 20 ms frame from the mic (640 bytes)
  onAudio(buf: Buffer) {
    const frame = bufferToInt16(buf);  // bytes → Int16 samples (Lesson 1, aligned copy)
    this.frames.push(frame);
    this.samples += frame.length;
    if (this.frames.length % 50 === 0) {           // 50 frames × 20 ms = 1 second
      this.log(`${this.frames.length} frames = ${(this.samples / SAMPLE_RATE).toFixed(1)} s of audio`);
    }
  }

  // The WebSocket closed: join all frames and save one WAV
  end() {
    const all = new Int16Array(this.samples);
    let offset = 0;
    for (const f of this.frames) { all.set(f, offset); offset += f.length; }

    const file = `out-${this.id}.wav`;
    writeWav(file, all, SAMPLE_RATE);
    const audioSec = this.samples / SAMPLE_RATE;
    const realSec = (Date.now() - this.started) / 1000;
    this.log(`saved ${file}: ${audioSec.toFixed(2)} s of audio in ${realSec.toFixed(2)} s of real time`);
  }

  private log(msg: string) {
    console.log(`[call ${this.id}] ${msg}`);
  }
}
