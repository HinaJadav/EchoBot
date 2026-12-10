// Test caller: plays a 16 kHz mono PCM16 WAV into the server as 20 ms mic frames.
// Usage (server running): npm run send-wav -- path/to/file.wav [port, default 8080]
//   --realtime  one frame every 20 ms, like a real mic (barge-in timing needs this)
//   --twice     realtime; once the bot starts replying, plays the file again over it
//   --turns N   plays the file N times in one call, waiting for each reply to end
//               (step 16: the server prints latency median / p95 when the call closes)
import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";

const FRAME_BYTES = 640; // 320 samples × 2 bytes = 20 ms at 16 kHz

const args = process.argv.slice(2);
const twice = args.includes("--twice");
const realtime = twice || args.includes("--realtime");
const turnsAt = args.indexOf("--turns");
const turns = turnsAt === -1 ? 1 : Number(args[turnsAt + 1]);
if (!Number.isInteger(turns) || turns < 1) {
  console.error("--turns needs a whole number, e.g. --turns 20");
  process.exit(1);
}
// The number after --turns is not the file or the port.
const positional = args.filter(
  (arg, i) => !arg.startsWith("--") && (turnsAt === -1 || i !== turnsAt + 1),
);
const file = positional[0];
const port = positional[1] ?? "8080"; // another port = a second server, e.g. mock-only
if (!file) {
  console.error(
    "usage: npm run send-wav -- <file.wav> [port] [--realtime] [--twice] [--turns N]",
  );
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
const frames: Buffer[] = [];
for (let start = 0; start + FRAME_BYTES <= pcm.length; start += FRAME_BYTES) {
  frames.push(pcm.subarray(start, start + FRAME_BYTES));
}

let botState = "listening"; // from the server's "state" messages
let repliesDone = 0; // times the bot went back to "listening": one per finished turn
const start = performance.now();
const at = () => `${((performance.now() - start) / 1000).toFixed(2)}s`;

// Without realtime: as fast as possible, the server's queue keeps them in order.
async function play(list: Buffer[]): Promise<void> {
  for (const frame of list) {
    socket.send(frame);
    if (realtime) {
      await sleep(20);
    }
  }
}

const socket = new WebSocket(`ws://localhost:${port}`);
socket.on("message", (data, isBinary) => {
  if (isBinary) {
    // Bot audio (step 9): just show its size, printing bytes as text is garbage.
    const bytes = (data as Buffer).length;
    console.log(
      `server: audio ${bytes} bytes (${(bytes / 32000).toFixed(2)} s)`,
    );
  } else {
    const msg = JSON.parse(data.toString()) as { type: string; state?: string };
    if (msg.type === "state" && msg.state) {
      if (msg.state === "listening" && botState !== "listening") {
        repliesDone += 1;
      }
      botState = msg.state;
    }
    console.log(`${at()} server:`, data.toString());
  }
});
socket.on("error", (err) => {
  console.error("cannot connect, is the server running?", err.message);
  process.exit(1);
});
const silence = new Array<Buffer>(50).fill(Buffer.alloc(FRAME_BYTES)); // 1 s

// One polite turn: say the sentence, go quiet so it ends, wait for the whole reply.
// Waiting matters: the next sentence during the reply would be a barge-in.
async function oneTurn(n: number): Promise<void> {
  const before = repliesDone;
  await play(frames);
  await play(silence);
  const deadline = performance.now() + 30000;
  while (repliesDone === before) {
    if (performance.now() > deadline) {
      console.log(`${at()} turn ${n}: no reply after 30 s, going on`);
      return;
    }
    await sleep(10);
  }
  console.log(`${at()} turn ${n} of ${turns} done`);
}

socket.on("open", async () => {
  if (turns > 1) {
    for (let n = 1; n <= turns; n++) {
      await oneTurn(n);
    }
    socket.close(); // the server prints the latency table on close
    return;
  }
  await play(frames);
  console.log(`${at()} sent ${frames.length} frames`);
  if (twice) {
    while (botState !== "speaking") {
      await sleep(10);
    }
    await sleep(500); // let the caller hear a bit of the reply first
    console.log(`${at()} caller talks over the bot now`);
    await play(frames);
  }
  // 1 s of silence, so the last utterance ends on its own.
  await play(silence);
  socket.send(JSON.stringify({ type: "stop" }));
  console.log(`${at()} stop sent`);
  // Give the server time to finish VAD and the turns (STT → LLM → TTS) before closing.
  setTimeout(() => socket.close(), 5000);
});
