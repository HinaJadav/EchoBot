import { describe, expect, it } from "vitest";
import type {
  ChatMessage,
  LanguageModel,
  LlmReply,
} from "../providers/providers.js";
import { askLlm, MAX_TOOL_ROUNDS } from "./ask.js";

// Fake LLM: records what it was sent, answers with how many messages it saw.
function fakeLlm(seen: ChatMessage[][]): LanguageModel {
  return {
    chat: async (messages) => {
      seen.push(structuredClone(messages)); // copy: history keeps changing after the call
      return { text: `saw ${messages.length}`, toolCalls: [] };
    },
  };
}

describe("askLlm", () => {
  it("sends the whole history and appends the answer to it", async () => {
    const seen: ChatMessage[][] = [];
    const history: ChatMessage[] = [{ role: "system", content: "be brief" }];

    history.push({ role: "user", content: "my name is Hina" });
    expect(await askLlm(fakeLlm(seen), history, () => {})).toBe("saw 2");

    history.push({ role: "user", content: "what is my name?" });
    expect(await askLlm(fakeLlm(seen), history, () => {})).toBe("saw 4");

    // Turn 2's request still carried turn 1: that is the bot's memory.
    expect(seen[1].map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(history[2]).toEqual({ role: "assistant", content: "saw 2" });
  });
});

// Scripted LLM: returns the given replies in order.
function scripted(replies: LlmReply[]): LanguageModel {
  let i = 0;
  return {
    chat: async () => {
      const reply = replies[i];
      i += 1;
      return reply;
    },
  };
}

const askHours: LlmReply = {
  text: "",
  toolCalls: [
    {
      id: "call_7",
      type: "function",
      function: { name: "getClinicInfo", arguments: '{"topic":"hours"}' },
    },
  ],
};

describe("askLlm tool loop", () => {
  it("runs the tool, sends the result back, returns the final answer", async () => {
    const history: ChatMessage[] = [{ role: "user", content: "when open?" }];
    const llm = scripted([askHours, { text: "We open at 10.", toolCalls: [] }]);
    expect(await askLlm(llm, history, () => {})).toBe("We open at 10.");
    expect(history.map((m) => m.role)).toEqual([
      "user",
      "assistant", // with tool_calls
      "tool", // our result, linked by id
      "assistant", // the spoken answer
    ]);
    const toolMsg = history[2] as { tool_call_id: string; content: string };
    expect(toolMsg.tool_call_id).toBe("call_7");
    expect(JSON.parse(toolMsg.content)).toHaveProperty("hours");
  });

  it("stops a model that asks for tools forever", async () => {
    const history: ChatMessage[] = [{ role: "user", content: "loop" }];
    const llm = scripted([askHours, askHours, askHours, askHours]);
    await expect(askLlm(llm, history, () => {})).rejects.toThrow(
      `after ${MAX_TOOL_ROUNDS} rounds`,
    );
  });
});

describe("askLlm streaming", () => {
  it("passes text pieces from every round to onText", async () => {
    const history: ChatMessage[] = [{ role: "user", content: "when open?" }];
    let round = 0;
    const llm: LanguageModel = {
      chat: async (_messages, _tools, onText) => {
        round += 1;
        if (round === 1) {
          onText("Let me check. ");
          return { ...askHours, text: "Let me check." };
        }
        onText("We open ");
        onText("at 10.");
        return { text: "We open at 10.", toolCalls: [] };
      },
    };
    const pieces: string[] = [];
    await askLlm(llm, history, (piece) => pieces.push(piece));
    expect(pieces).toEqual(["Let me check. ", "We open ", "at 10."]);
  });
});

describe("askLlm barge-in", () => {
  it("aborted while the model picks a tool: the tool never runs, nothing added", async () => {
    const history: ChatMessage[] = [{ role: "user", content: "book 10 am" }];
    const controller = new AbortController();
    const llm: LanguageModel = {
      chat: async () => {
        controller.abort(); // the caller starts talking during this request
        return askHours;
      },
    };
    await expect(
      askLlm(llm, history, () => {}, controller.signal),
    ).rejects.toThrow(/aborted/);
    expect(history.map((m) => m.role)).toEqual(["user"]); // no tool call, no result
  });
});
