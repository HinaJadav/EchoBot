import { SAMPLE_RATE } from "../audio/pcm.js";

// Barge-in = the caller talks over the bot, and the bot stops at once.
// Everything here is pure (time is passed in), so every rule has a test.

// Step 15: the caller must make this much voiced sound OVER the bot before it stops.
// A fresh sentence already needed minSpeechMs (200 ms) for speech_start, so ~0.5 s
// in total: a cough or "hmm" is shorter, a real sentence is longer.
export const BARGE_IN_MS = 300;

// Bot audio goes out faster than real time (TTS is quicker than speech), so "all
// audio sent" is not "caller heard it all". The browser plays chunks back to back,
// so the server can work out when each chunk plays: start = when the previous one ends.
export class PlaybackClock {
  private endMs = 0; // when the last audio sent so far finishes playing

  // Bot audio (PCM16 16 kHz) sent at nowMs. Returns when it will play.
  add(samples: number, nowMs: number): { startMs: number; endMs: number } {
    // Nothing queued in the browser (endMs in the past) → plays right now.
    const startMs = Math.max(nowMs, this.endMs);
    this.endMs = startMs + (samples * 1000) / SAMPLE_RATE;
    return { startMs: startMs, endMs: this.endMs };
  }

  get endsAtMs(): number {
    return this.endMs;
  }

  // The browser dropped its queue ("clear"): nothing is playing from now on.
  clear(nowMs: number): void {
    this.endMs = nowMs;
  }
}

// One sentence of the reply and when the caller hears it (PlaybackClock times).
export type SpokenPart = { text: string; startMs: number; endMs: number };

// What the caller really heard before atMs. Goes into the history instead of the full
// reply: otherwise the LLM "remembers" saying things the caller never heard.
// The sentence playing at atMs is cut by time: 40% played → its first 40% of words.
export function heardText(parts: SpokenPart[], atMs: number): string {
  const heard: string[] = [];
  for (const part of parts) {
    if (part.startMs >= atMs) {
      break; // not started yet, and neither are the ones after it
    }
    if (part.endMs <= atMs) {
      heard.push(part.text); // played to the end
      continue;
    }
    const words = part.text.split(" ");
    const played = (atMs - part.startMs) / (part.endMs - part.startMs);
    const count = Math.floor(words.length * played);
    if (count > 0) {
      heard.push(words.slice(0, count).join(" "));
    }
  }
  return heard.join(" ");
}

// Step 15: decides when the caller's speech over the bot is long enough to stop it.
// update() on every chunk where the caller is speaking while the bot is;
// reset() on every chunk where they are not (bot quiet, or the caller stopped).
export class BargeInGuard {
  private readonly voiceThreshold: number;
  private voicedMs = 0;

  constructor(voiceThreshold: number) {
    this.voiceThreshold = voiceThreshold; // same prob that counts as speech for VAD
  }

  // true = enough speech over the bot: barge in now.
  update(prob: number, chunkMs: number): boolean {
    // Only voiced chunks count: the silent tail of a cough doesn't add up.
    if (prob >= this.voiceThreshold) {
      this.voicedMs += chunkMs;
    }
    return this.voicedMs >= BARGE_IN_MS;
  }

  // The overlap ended before BARGE_IN_MS: it was a cough, start counting from 0 again.
  reset(): void {
    this.voicedMs = 0;
  }
}
