import fs from "node:fs/promises";
import path from "node:path";
import {
  bufferToInt16,
  FRAME_BYTES,
  FRAME_SAMPLES,
  SAMPLE_RATE,
} from "../audio/pcm.js";
import { encodeWav } from "../audio/wav.js";
import { parseMessage } from "../protocol/messages.js";

const RECORDINGS_DIR = "recordings";

// One WebSocket = one CallSession. All per-call data lives here, never in globals.
export class CallSession {
  private readonly callId: number;
  private frames: Int16Array[] = [];

  constructor(callId: number) {
    this.callId = callId;
    this.log("connected");
  }

  onAudio(buf: Buffer): void {
    if (buf.length !== FRAME_BYTES) {
      this.log(
        `bad frame: ${buf.length} bytes, expected ${FRAME_BYTES}, ignored`,
      );
      return;
    }
    this.frames.push(bufferToInt16(buf));
  }

  onText(text: string): void {
    const msg = parseMessage(text);
    if (msg === null) {
      this.log(`bad message, ignored: ${text}`);
      return;
    }
    if (msg.type === "stop") {
      void this.saveWav();
      return;
    }
    this.log(`got ${msg.type}`);
  }

  onClose(): void {
    this.log("closed");
    void this.saveWav();
  }

  private async saveWav(): Promise<void> {
    if (this.frames.length === 0) {
      return;
    }
    // Take the frames first, so a "stop" followed by close can't save them twice.
    const frames = this.frames;
    this.frames = [];

    const samples = new Int16Array(frames.length * FRAME_SAMPLES);
    for (let i = 0; i < frames.length; i++) {
      samples.set(frames[i], i * FRAME_SAMPLES);
    }

    const file = path.join(RECORDINGS_DIR, `out-${this.callId}.wav`);
    try {
      await fs.mkdir(RECORDINGS_DIR, { recursive: true });
      await fs.writeFile(file, encodeWav(samples, SAMPLE_RATE));
      this.log(
        `saved ${file} (${frames.length} frames = ${samples.length / SAMPLE_RATE} s)`,
      );
    } catch (err) {
      this.log(`could not save ${file}: ${(err as Error).message}`);
    }
  }

  private log(text: string): void {
    console.log(`[call ${this.callId}] ${text}`);
  }
}
