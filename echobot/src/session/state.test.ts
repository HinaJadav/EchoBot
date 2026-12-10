import { describe, expect, it } from "vitest";
import { canMove, ConversationState, type BotState } from "./state.js";

describe("canMove", () => {
  it("allows the normal turn: listening → thinking → speaking → listening", () => {
    expect(canMove("listening", "thinking")).toBe(true);
    expect(canMove("thinking", "speaking")).toBe(true);
    expect(canMove("speaking", "listening")).toBe(true);
  });

  it("allows thinking → listening (nothing to say, e.g. STT heard noise)", () => {
    expect(canMove("thinking", "listening")).toBe(true);
  });

  it("rejects skipping thinking", () => {
    expect(canMove("listening", "speaking")).toBe(false);
  });
});

describe("ConversationState", () => {
  it("reports each change once, ignores repeats", () => {
    const changes: string[] = [];
    const state = new ConversationState((from, to) =>
      changes.push(`${from}→${to}`),
    );
    const steps: BotState[] = ["thinking", "speaking", "speaking", "listening"];
    for (const s of steps) {
      state.moveTo(s);
    }
    expect(changes).toEqual([
      "listening→thinking",
      "thinking→speaking",
      "speaking→listening",
    ]);
  });

  it("throws on a bad move and keeps the old state", () => {
    const state = new ConversationState(() => {});
    expect(() => state.moveTo("speaking")).toThrow(
      "bad state change listening → speaking",
    );
    expect(state.current).toBe("listening");
  });
});
