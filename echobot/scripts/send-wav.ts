// Test caller: plays a 16 kHz mono PCM16 WAV into the server as 20 ms mic frames.
// Usage (server running): npm run send-wav -- path/to/file.wav [port, default 8080]
import fs from "node:fs";
import { WebSocket } from "ws";

const FRAME_BYTES = 640; // 320 samples × 2 bytes = 20 ms at 16 kHz

const file = process.argv[2];
const port = process.argv[3] ?? "8080"; // another port = a second server, e.g. mock-only
if (!file) {
  console.error("usage: npm run send-wav -- <file.wav> [port]");
  process.exit(1);
}
const wav = fs.readFileSync(file);
const rate = wav.readUInt32LE(24);
const channels = wav.readUInt16LE(22);
const bits = wav.readUInt16LE(34);
if (rate !== 16000 || channels !== 1 || bits !== 16) {
  console.error(
    `need 16000 Hz mono 16-bit, got ${rate} Hz, ${channels} ch, ${bits}-bit`,
  );
  process.exit(1);
}
const pcm = wav.subarray(44);

const socket = new WebSocket(`ws://localhost:${port}`);
socket.on("message", (data, isBinary) => {
  if (isBinary) {
    // Bot audio (step 9): just show its size, printing bytes as text is garbage.
    const bytes = (data as Buffer).length;
    console.log(
      `server: audio ${bytes} bytes (${(bytes / 32000).toFixed(2)} s)`,
    );
  } else {
    console.log("server:", data.toString());
  }
});
socket.on("error", (err) => {
  console.error("cannot connect, is the server running?", err.message);
  process.exit(1);
});
socket.on("open", () => {
  // Sent as fast as possible, not in real time: the server's queue keeps them in order.
  let frames = 0;
  for (let start = 0; start + FRAME_BYTES <= pcm.length; start += FRAME_BYTES) {
    socket.send(pcm.subarray(start, start + FRAME_BYTES));
    frames += 1;
  }
  socket.send(JSON.stringify({ type: "stop" }));
  console.log(`sent ${frames} frames (${(frames * 0.02).toFixed(1)} s) + stop`);
  // Give the server time to finish VAD and the turns (STT → LLM → TTS) before closing.
  setTimeout(() => socket.close(), 5000);
});
