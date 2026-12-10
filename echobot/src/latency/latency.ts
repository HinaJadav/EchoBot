// Step 16: how long each step of a turn takes, and median / p95 over many turns.
// Pure: times are passed in, so every rule has a test.

// The steps of one turn, in the order they happen. Each is "ms since the previous one".
//   endSilence  caller stops talking → speech_end (VAD waits this long on purpose)
//   wait        speech_end → this turn starts (the previous turn is still playing)
//   stt         turn starts → transcript
//   llm         transcript → first full sentence from the LLM
//   tts         first sentence → its first audio chunk sent to the caller
// voiceToVoice = all four added up: caller stops → bot starts talking (server side).
export const STEPS = ["endSilence", "wait", "stt", "llm", "tts"] as const;
export type Step = (typeof STEPS)[number];
export type TurnLatency = Record<Step | "voiceToVoice", number>;

// The marks the session sets during a turn, in wall-clock ms (performance.now()).
type Mark = "turnStart" | "transcript" | "firstSentence" | "firstAudio";

// One per turn. Starts at speech_end; endSilenceMs comes from VAD, not the clock,
// because the caller stopped talking before we could know it.
export class TurnTimer {
  private readonly speechEndMs: number;
  private readonly endSilenceMs: number;
  private readonly marks = new Map<Mark, number>();

  constructor(speechEndMs: number, endSilenceMs: number) {
    this.speechEndMs = speechEndMs;
    this.endSilenceMs = endSilenceMs;
  }

  // Only the first mark counts: sentence 2 or audio chunk 5 must not move it.
  mark(name: Mark, nowMs: number): void {
    if (!this.marks.has(name)) {
      this.marks.set(name, nowMs);
    }
  }

  // null = the turn never reached the caller's ear (empty STT, error before audio):
  // it has no voice-to-voice time, so it must not count in the median.
  result(): TurnLatency | null {
    const turnStart = this.marks.get("turnStart");
    const transcript = this.marks.get("transcript");
    const firstSentence = this.marks.get("firstSentence");
    const firstAudio = this.marks.get("firstAudio");
    if (
      turnStart === undefined ||
      transcript === undefined ||
      firstSentence === undefined ||
      firstAudio === undefined
    ) {
      return null;
    }
    // Said during the bot's reply: the turn queues behind it. Without its own step,
    // that wait looked like a 7 s STT (real call, 2026-12-10).
    const wait = Math.round(turnStart - this.speechEndMs);
    const stt = Math.round(transcript - turnStart);
    const llm = Math.round(firstSentence - transcript);
    const tts = Math.round(firstAudio - firstSentence);
    return {
      endSilence: this.endSilenceMs,
      wait: wait,
      stt: stt,
      llm: llm,
      tts: tts,
      voiceToVoice: this.endSilenceMs + wait + stt + llm + tts,
    };
  }
}

// Nearest-rank percentile: the smallest value with at least p% of values at or below it.
// [10, 20, 30, 40] → p50 = 20, p95 = 40. Always a real measured value, never averaged.
export function percentile(values: number[], p: number): number {
  if (values.length === 0) {
    throw new Error("percentile of no values");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.max(rank, 1) - 1];
}

// The table logged when a call ends. p95 needs ~20 turns to mean anything:
// with fewer, it is just the slowest turn.
export function latencySummary(turns: TurnLatency[]): string[] {
  if (turns.length === 0) {
    return ["latency: no complete turns"];
  }
  const lines = [`latency over ${turns.length} turns (ms):`];
  lines.push(
    `  ${"step".padEnd(12)} ${"median".padStart(6)} ${"p95".padStart(6)}`,
  );
  const names: (Step | "voiceToVoice")[] = [...STEPS, "voiceToVoice"];
  for (const name of names) {
    const values: number[] = [];
    for (const turn of turns) {
      values.push(turn[name]);
    }
    const median = String(percentile(values, 50)).padStart(6);
    const p95 = String(percentile(values, 95)).padStart(6);
    lines.push(`  ${name.padEnd(12)} ${median} ${p95}`);
  }
  return lines;
}
