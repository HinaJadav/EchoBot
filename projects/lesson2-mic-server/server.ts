// server.ts: serves the page AND accepts audio over WebSocket on the same port
import http from "http";
import { readFileSync } from "fs";
import { join } from "path";
import { WebSocketServer, WebSocket } from "ws";
import { writeWav } from "./audio";

const PORT = 8080;
const SAMPLE_RATE = 16000;

// 1. A tiny HTTP server for index.html and mic-processor.js
const files: Record<string, string> = {
  "/": "index.html",
  "/index.html": "index.html",
  "/mic-processor.js": "mic-processor.js",
};
const server = http.createServer((req, res) => {
  const name = files[req.url ?? ""];
  if (!name) { res.writeHead(404); res.end("not found"); return; }
  const type = name.endsWith(".js") ? "text/javascript" : "text/html";
  res.writeHead(200, { "Content-Type": type });
  res.end(readFileSync(join(__dirname, "public", name)));
});

// 2. The WebSocket server shares the same HTTP server (same port)
const wss = new WebSocketServer({ server });

// 3. One connection = one session
class AudioSession {
  chunks: Buffer[] = [];
  bytes = 0;
  started = Date.now();

  constructor(private ws: WebSocket, private id: number) {}

  onAudio(chunk: Buffer) {
    this.chunks.push(chunk);
    this.bytes += chunk.length;
    if (this.chunks.length % 50 === 0) {               // every 50 chunks = 1 second
      console.log(`[${this.id}] ${this.chunks.length} chunks, ${(this.bytes / 32000).toFixed(1)} s of audio`);
    }
  }

  onEnd() {
    const all = Buffer.concat(this.chunks);
    const copy = new Uint8Array(all);                  // aligned copy (Lesson 1, Part 9)
    const samples = new Int16Array(copy.buffer, 0, copy.length >> 1);
    const file = `out-${this.id}.wav`;
    writeWav(file, samples, SAMPLE_RATE);
    const audioSec = samples.length / SAMPLE_RATE;
    const wallSec = (Date.now() - this.started) / 1000;
    console.log(`[${this.id}] saved ${file}: ${audioSec.toFixed(2)} s of audio in ${wallSec.toFixed(2)} s of real time`);
  }
}

let nextId = 1;
wss.on("connection", (ws, req) => {
  const session = new AudioSession(ws, nextId++);
  console.log("connected", req.url);

  ws.on("message", (data, isBinary) => {
    if (isBinary) session.onAudio(data as Buffer);
    else console.log("text message:", data.toString());
  });
  ws.on("close", () => session.onEnd());
  ws.on("error", (err) => console.error("ws error", err));
});

server.listen(PORT, () => console.log(`open http://localhost:${PORT}`));
