// tts-test.ts: npx tsx --env-file=.env ex4/tts-test.ts
import { writeWav } from "./audio";
import { SarvamTts } from "./providers";

const text = "તમારો ટોકન નંબર 14 છે, 11:15 વાગે આવજો.";
const voices = ["shubh", "priya", "ritu"]; // try others from the bulbul:v3 list

(async () => {
  const tts = new SarvamTts();
  for (const voice of voices) {
    const t0 = performance.now();
    const pcm = await tts.synthesize(text, "gu-IN", voice);
    const ms = performance.now() - t0;
    const file = `tts-${voice}.wav`;
    writeWav(file, pcm, 16000);
    console.log(`${voice}: ${(pcm.length / 16000).toFixed(2)} s of audio in ${ms.toFixed(0)} ms → ${file}`);
  }
})();
