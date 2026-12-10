// What the bot is doing right now. One per call (lives in CallSession).
//   listening: waiting for the caller to speak
//   thinking:  a turn is running (STT → LLM), nothing to say yet
//   speaking:  the bot's audio is being sent to the caller
// Phase E (barge-in) asks "is the bot speaking?" here, so the answer must be right.
export type BotState = "listening" | "thinking" | "speaking";

// Every move the bot may make. Anything else is a bug in the turn code.
const ALLOWED: Record<BotState, BotState[]> = {
  listening: ["thinking"], // a turn starts
  thinking: ["speaking", "listening"], // first audio out, or nothing to say
  // Stays "speaking" between sentences of one reply: the browser is still playing.
  speaking: ["listening"], // turn done
};

// Pure, so the table above can be tested without a session.
export function canMove(from: BotState, to: BotState): boolean {
  return ALLOWED[from].includes(to);
}

export class ConversationState {
  private state: BotState = "listening";
  private readonly onChange: (from: BotState, to: BotState) => void;

  constructor(onChange: (from: BotState, to: BotState) => void) {
    this.onChange = onChange;
  }

  get current(): BotState {
    return this.state;
  }

  // Same state again = no-op (e.g. "speaking" for every audio chunk of one sentence).
  moveTo(next: BotState): void {
    if (next === this.state) {
      return;
    }
    if (!canMove(this.state, next)) {
      throw new Error(`bad state change ${this.state} → ${next}`);
    }
    const from = this.state;
    this.state = next;
    this.onChange(from, next);
  }
}
