// Run a WAV through energy VAD and Silero VAD, clean and with added noise
import { readFileSync } from "fs";
import { Rechunker, SileroVad, TurnDetector, loadSileroModel, energyProbability, rms } from "./vad";

function readWav16k(path: string): Int16Array {
  const b = readFileSync(path);
  let p = 12;
  while (p < b.length) {
    const id = b.toString("ascii", p, p + 4), size = b.readUInt32LE(p + 4);
    if (id === "data") return new Int16Array(new Uint8Array(b.subarray(p + 8, p + 8 + size)).buffer);
    p += 8 + size;
  }
  throw new Error("no data chunk");
}

function addNoise(s: Int16Array, level: number): Int16Array {
  const out = new Int16Array(s.length);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < s.length; i++) out[i] = Math.max(-32768, Math.min(32767, s[i] + rnd() * level));
  return out;
}

async function run(label: string, audio: Int16Array, useSilero: boolean, model: any) {
  const vad = new SileroVad(model);
  const turns = new TurnDetector();
  const rechunk = new Rechunker(512);
  const events: string[] = [];
  let t = 0;
  for (let i = 0; i < audio.length; i += 320) {          // feed 20 ms frames, like the mic does
    for (const chunk of rechunk.push(audio.subarray(i, i + 320))) {
      t += 32;
      const p = useSilero ? await vad.probability(chunk) : energyProbability(chunk);
      const ev = turns.update(p, 32);
      if (ev) events.push(`${(t / 1000).toFixed(2)}s ${ev}`);
    }
  }
  const starts = events.filter((e) => e.includes("start")).length;
  console.log(`\n${label}: ${starts} turns`);
  console.log(events.slice(0, 8).join("\n"));
}

(async () => {
  const model = await loadSileroModel();
  const clean = readWav16k("speech-sample.wav").subarray(0, 16000 * 20); // first 20 s
  const noisy = addNoise(clean, 3000);
  console.log("rms clean:", rms(clean).toFixed(0), " rms noise only:", rms(addNoise(new Int16Array(16000), 3000)).toFixed(0));
  await run("ENERGY, clean", clean, false, model);
  await run("SILERO, clean", clean, true, model);
  await run("ENERGY, noisy", noisy, false, model);
  await run("SILERO, noisy", noisy, true, model);
})();
