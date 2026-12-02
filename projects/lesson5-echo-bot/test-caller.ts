// test-caller.ts: pretends to be the browser. Streams speech-sample.wav at real speed,
// plays back nothing, but reports what the server sent. Scenario:
//   1. say sentence 1, then stay quiet → the bot should answer fully
//   2. say sentence 2, wait 1.3 s, then talk over the bot → barge-in ("clear")
import WebSocket from "ws";
import { readWav } from "./providers";

const { samples } = readWav("speech-sample.wav");
const sec = (a: number, b: number) => samples.subarray(a * 16000, b * 16000);
const silence = (s: number) => new Int16Array(s * 16000);
const plan: Int16Array[] = [sec(0, 2.7), silence(6), sec(2.9, 7.5), silence(1.3), sec(9.5, 12), silence(4)];

const ws = new WebSocket(`ws://localhost:${process.env.PORT ?? 8080}/browser`);
const t0 = Date.now();
const at = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(5) + "s";
let audioMs = 0, playTimer: NodeJS.Timeout | null = null;

ws.on("message", (data, isBinary) => {
  if (isBinary) {
    const ms = ((data as Buffer).length / 32000) * 1000;
    audioMs += ms;
    // pretend to play it: report playback_done when the queued audio would have finished
    if (playTimer) clearTimeout(playTimer);
    playTimer = setTimeout(() => { ws.send(JSON.stringify({ type: "playback_done" })); console.log(`${at()}  (playback done)`); }, audioMs);
    return;
  }
  const msg = JSON.parse(data.toString());
  if (msg.type === "clear") { audioMs = 0; if (playTimer) clearTimeout(playTimer); }
  console.log(`${at()}  ${JSON.stringify(msg)}`);
});

ws.on("open", async () => {
  for (const part of plan) {
    for (let i = 0; i < part.length; i += 320) {
      const f = part.slice(i, i + 320);
      ws.send(Buffer.from(f.buffer));
      await new Promise((r) => setTimeout(r, 20));
      audioMs = Math.max(0, audioMs - 20);
    }
  }
  ws.close();
  setTimeout(() => process.exit(0), 500);
});
