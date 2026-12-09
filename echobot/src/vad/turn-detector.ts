export type TurnEvent = "speech_start" | "speech_end";

export type TurnOptions = {
  startThreshold: number; // prob at or above this = speech
  endThreshold: number; // while speaking, prob must drop below this to count as silence
  minSpeechMs: number; // speech shorter than this (cough, click) never starts a turn
  endSilenceMs: number; // this much silence ends the turn
};

export const DEFAULT_TURN_OPTIONS: TurnOptions = {
  startThreshold: 0.5,
  endThreshold: 0.35, // lower than start: a gap between the two stops flicker at ~0.5 (hysteresis)
  minSpeechMs: 200,
  endSilenceMs: 600,
};

// Turns a stream of speech probabilities into "speech_start" / "speech_end" events.
// Pure: no audio, no model, no time. Easy to test with made-up numbers.
export class TurnDetector {
  private readonly opts: TurnOptions;
  private speaking = false;
  private speechMs = 0;
  private silenceMs = 0;

  constructor(opts: TurnOptions) {
    this.opts = opts;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  // Back to "not speaking", e.g. when the call stops in the middle of a sentence.
  reset(): void {
    this.speaking = false;
    this.speechMs = 0;
    this.silenceMs = 0;
  }

  update(prob: number, chunkMs: number): TurnEvent | null {
    if (!this.speaking) {
      if (prob < this.opts.startThreshold) {
        this.speechMs = 0; // the burst was too short: start counting again
        return null;
      }
      this.speechMs += chunkMs;
      if (this.speechMs < this.opts.minSpeechMs) {
        return null;
      }
      this.speaking = true;
      this.silenceMs = 0;
      return "speech_start";
    }

    if (prob >= this.opts.endThreshold) {
      this.silenceMs = 0; // still talking: a short pause doesn't end the turn
      return null;
    }
    this.silenceMs += chunkMs;
    if (this.silenceMs < this.opts.endSilenceMs) {
      return null;
    }
    this.speaking = false;
    this.speechMs = 0;
    return "speech_end";
  }
}
