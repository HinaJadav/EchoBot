import { writeWav } from "./audio";
const rate = 8000;
const tone8k = new Int16Array(rate * 1);
for (let i = 0; i < tone8k.length; i++) {
  const t = i / rate;
  tone8k[i] = Math.round(Math.sin(2 * Math.PI * 440 * t) * 0.5 * 32767);
}
writeWav("correct.wav",  tone8k, 8000);
writeWav("chipmunk.wav", tone8k, 16000);
writeWav("slowmo.wav",   tone8k, 4000);
