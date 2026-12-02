// stt-test.ts: npx tsx --env-file=.env ex4/stt-test.ts utt-1-1.wav gu-IN
import { SarvamStt, readWav, Lang } from "./providers";

const [file, lang = "unknown"] = process.argv.slice(2);
if (!file) throw new Error("usage: stt-test.ts <file.wav> [gu-IN|hi-IN|en-IN|unknown]");

(async () => {
  const { samples, sampleRate } = readWav(file);
  if (sampleRate !== 16000) throw new Error(`need a 16 kHz WAV, got ${sampleRate}`);
  const stt = new SarvamStt();
  const t0 = performance.now();
  const { text, lang: detected } = await stt.transcribe(samples, lang as Lang | "unknown");
  const ms = performance.now() - t0;
  console.log(`audio:    ${(samples.length / 16000).toFixed(2)} s`);
  console.log(`language: ${detected}`);
  console.log(`text:     ${text}`);
  console.log(`STT took: ${ms.toFixed(0)} ms`);
})();
