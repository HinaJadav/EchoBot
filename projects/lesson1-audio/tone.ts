// tone.ts (Lesson 1, Part 6): make a sound out of numbers
import { writeWav } from "./audio";
const sampleRate = 16000;
const samples = new Int16Array(sampleRate * 1);
for (let i = 0; i < samples.length; i++) {
  const t = i / sampleRate;
  samples[i] = Math.round(Math.sin(2 * Math.PI * 440 * t) * 0.5 * 32767);
}
console.log(Array.from(samples.slice(0, 37)));
writeWav("tone.wav", samples, sampleRate);
