import fs from "node:fs/promises";
import path from "node:path";
import type { InferenceSession } from "onnxruntime-node";
import { bufferToInt16, FRAME_BYTES, SAMPLE_RATE } from "../audio/pcm.js";
import { encodeWav } from "../audio/wav.js";
import { parseMessage } from "../protocol/messages.js";
import { rms } from "../vad/energy.js";
import { Rechunker } from "../vad/rechunker.js";
import { SileroVad, VAD_CHUNK, VAD_CHUNK_MS } from "../vad/silero.js";
import { TurnDetector, type TurnOptions } from "../vad/turn-detector.js";
import { UtteranceCollector } from "../vad/utterance.js";

const RECORDINGS_DIR = "recordings";
const PRE_ROLL_MS = 300; // audio kept from before the speech was confirmed

// What a session needs from outside. Passed in, so the session never reaches for globals.
export type SessionDeps = {
  vadModel: InferenceSession; // loaded once by the server, shared read-only
  turnOptions: TurnOptions;
  vadDebug: boolean;
  send: (msg: object) => void; // JSON message to this call's browser
};

// One WebSocket = one CallSession. All per-call data lives here, never in globals.
export class CallSession {
  private readonly callId: number;
  private readonly deps: SessionDeps;
  private frames: Int16Array[] = []; // the whole call, for out-N.wav
  private readonly rechunker = new Rechunker(VAD_CHUNK);
  private readonly vad: SileroVad; // this call's own VAD memory
  private readonly detector: TurnDetector;
  private readonly utterance: UtteranceCollector;
  private utteranceCount = 0;
  // Promise queue: each frame's work starts only after the previous frame's work is done,
  // so chunks reach Silero (which has memory) in the order they were spoken.
  private queue: Promise<void> = Promise.resolve();

  constructor(callId: number, deps: SessionDeps) {
    this.callId = callId;
    this.deps = deps;
    this.vad = new SileroVad(deps.vadModel);
    this.detector = new TurnDetector(deps.turnOptions);
    const preRollMs = deps.turnOptions.minSpeechMs + PRE_ROLL_MS;
    this.utterance = new UtteranceCollector(
      Math.ceil(preRollMs / VAD_CHUNK_MS),
    );
    this.log("connected");
  }

  onAudio(buf: Buffer): void {
    if (buf.length !== FRAME_BYTES) {
      this.log(
        `bad frame: ${buf.length} bytes, expected ${FRAME_BYTES}, ignored`,
      );
      return;
    }
    const frame = bufferToInt16(buf);
    this.frames.push(frame);
    this.queue = this.queue
      .then(() => this.processFrame(frame))
      .catch((err) =>
        this.log(`VAD error, frame skipped: ${(err as Error).message}`),
      );
  }

  onText(text: string): void {
    const msg = parseMessage(text);
    if (msg === null) {
      this.log(`bad message, ignored: ${text}`);
      return;
    }
    if (msg.type === "stop") {
      void this.finish();
      return;
    }
    this.log(`got ${msg.type}`);
  }

  onClose(): void {
    this.log("closed");
    void this.finish();
  }

  private async processFrame(frame: Int16Array): Promise<void> {
    for (const chunk of this.rechunker.push(frame)) {
      const prob = await this.vad.probability(chunk);
      if (this.deps.vadDebug) {
        this.log(`prob ${prob.toFixed(2)}  rms ${Math.round(rms(chunk))}`);
      }
      this.utterance.add(chunk);
      const event = this.detector.update(prob, VAD_CHUNK_MS);
      if (event === "speech_start") {
        this.utterance.start();
        this.log("speech_start");
        this.deps.send({ type: "speech_start" });
      } else if (event === "speech_end") {
        this.endUtterance();
      }
    }
  }

  private endUtterance(): void {
    this.deps.send({ type: "speech_end" });
    const samples = this.utterance.end();
    this.utteranceCount += 1;
    this.log(`speech_end (${(samples.length / SAMPLE_RATE).toFixed(2)} s)`);
    void this.writeWav(
      `utt-${this.callId}-${this.utteranceCount}.wav`,
      samples,
    );
  }

  // Waits for queued frames, saves a half-finished utterance, then the whole call.
  private async finish(): Promise<void> {
    await this.queue;
    // Stopped mid-sentence: save what we have, and reset the detector so a later
    // finish() (stop, then close) or more audio doesn't think the old sentence goes on.
    if (this.utterance.isCollecting) {
      this.endUtterance();
    }
    this.detector.reset();
    if (this.frames.length === 0) {
      return;
    }
    // Take the frames first, so a "stop" followed by close can't save them twice.
    const frames = this.frames;
    this.frames = [];
    const samples = new Int16Array(frames.length * frames[0].length);
    for (let i = 0; i < frames.length; i++) {
      samples.set(frames[i], i * frames[i].length);
    }
    await this.writeWav(`out-${this.callId}.wav`, samples);
  }

  private async writeWav(name: string, samples: Int16Array): Promise<void> {
    const file = path.join(RECORDINGS_DIR, name);
    try {
      await fs.mkdir(RECORDINGS_DIR, { recursive: true });
      await fs.writeFile(file, encodeWav(samples, SAMPLE_RATE));
      this.log(
        `saved ${file} (${(samples.length / SAMPLE_RATE).toFixed(2)} s)`,
      );
    } catch (err) {
      this.log(`could not save ${file}: ${(err as Error).message}`);
    }
  }

  private log(text: string): void {
    console.log(`[call ${this.callId}] ${text}`);
  }
}
