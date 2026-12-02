// server.ts (Exercise 3): browser mic → VAD → speech_start / speech_end + one WAV per utterance
import http from "http";
import { readFileSync } from "fs";
import { join } from "path";
import { WebSocketServer } from "ws";
import * as ort from "onnxruntime-node";
import { writeWav } from "./audio";
import { Rechunker, SileroVad, TurnDetector, loadSileroModel } from "./vad";

const PORT = 8080;
const PREROLL_FRAMES = 20; // 20 × 20 ms = 400 ms of audio kept from before speech_start

// Serve the page from Exercise 2 (same index.html and mic-processor.js)
const files: Record<string, string> = { "/": "index.html", "/mic-processor.js": "mic-processor.js" };
const server = http.createServer((req, res) => {
  const name = files[req.url ?? ""];
  if (!name) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": name.endsWith(".js") ? "text/javascript" : "text/html" });
  res.end(readFileSync(join(__dirname, "public", name)));
});

class CallSession {
  private rechunk = new Rechunker(SileroVad.CHUNK);
  private vad: SileroVad;
  private turns = new TurnDetector();
  private preroll: Int16Array[] = [];   // the last few frames, always
  private utterance: Int16Array[] = []; // frames of the current turn
  private queue = Promise.resolve();    // process frames strictly one after another
  private audioMs = 0;                  // position in the audio stream
  private count = 0;

  constructor(model: ort.InferenceSession, private id: number) {
    this.vad = new SileroVad(model);    // own memory per call
  }

  onAudio(buf: Buffer) {
    const copy = new Uint8Array(buf);
    const frame = new Int16Array(copy.buffer, 0, copy.length >> 1);
    this.queue = this.queue.then(() => this.process(frame)).catch((e) => console.error(e));
  }

  private async process(frame: Int16Array) {
    this.audioMs += (frame.length / 16000) * 1000;

    // 1. Keep audio: always in the pre-roll, and in the utterance while speaking
    this.preroll.push(frame);
    if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
    if (this.turns.isSpeaking) this.utterance.push(frame);

    // 2. Run VAD on every complete 512-sample chunk
    for (const chunk of this.rechunk.push(frame)) {
      const prob = await this.vad.probability(chunk);
      const event = this.turns.update(prob, 32);
      if (event === "speech_start") {
        this.utterance = [...this.preroll]; // include the start of the word
        this.log("speech_start");
      }
      if (event === "speech_end") this.saveUtterance();
    }
  }

  end() {
    // call hung up mid-sentence: save what we have
    this.queue = this.queue.then(() => { if (this.turns.isSpeaking) this.saveUtterance(); });
  }

  private saveUtterance() {
    const total = this.utterance.reduce((n, f) => n + f.length, 0);
    const all = new Int16Array(total);
    let o = 0;
    for (const f of this.utterance) { all.set(f, o); o += f.length; }
    const file = `utt-${this.id}-${++this.count}.wav`;
    writeWav(file, all, 16000);
    this.log(`speech_end   → ${file} (${(total / 16000).toFixed(2)} s)`);
    this.utterance = [];
  }

  private log(msg: string) {
    console.log(`[call ${this.id}] ${(this.audioMs / 1000).toFixed(2)}s  ${msg}`);
  }
}

(async () => {
  const model = await loadSileroModel(join(__dirname, "silero_vad.onnx")); // load once
  const wss = new WebSocketServer({ server });
  let nextId = 1;
  wss.on("connection", (ws) => {
    const session = new CallSession(model, nextId++);
    ws.on("message", (data, isBinary) => { if (isBinary) session.onAudio(data as Buffer); });
    ws.on("close", () => { session.end(); console.log("call ended"); });
    ws.on("error", console.error);
  });
  server.listen(PORT, () => console.log(`open http://localhost:${PORT}`));
})();
