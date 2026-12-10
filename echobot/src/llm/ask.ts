import type {
  ChatMessage,
  LanguageModel,
  Tool,
} from "../providers/providers.js";
import { runToolCall, TOOLS } from "./tools.js";

// A model that keeps asking for tools would loop (and bill) forever. 3 rounds is plenty.
export const MAX_TOOL_ROUNDS = 3;

// One LLM turn. The caller's words are already the last message in `history`.
// Everything the model says (and every tool result) is added to `history`, so the
// next turn sees it: the API is stateless, the history we send IS its memory.
//
// Tool loop: model asks for a tool → we run it → send the result back → model answers.
// onText gets reply text as it streams, from every round (a model may say
// "Let me check." before asking for a tool), so the caller can speak it early.
export async function askLlm(
  llm: LanguageModel,
  history: ChatMessage[],
  onText: (piece: string) => void,
  signal?: AbortSignal,
  tools: Tool[] = TOOLS,
): Promise<string> {
  for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
    const reply = await llm.chat(history, tools, onText, signal);
    if (reply.toolCalls.length === 0) {
      history.push({ role: "assistant", content: reply.text });
      return reply.text;
    }
    // The caller talked over the bot while the model was choosing a tool: don't act
    // on a request they may be correcting (in Phase 1 the tool books a slot).
    signal?.throwIfAborted();
    // The assistant message with tool_calls must come first, then one "tool" message
    // per call id: the API rejects the next request if any call has no answer.
    history.push({
      role: "assistant",
      content: reply.text || null,
      tool_calls: reply.toolCalls,
    });
    for (const call of reply.toolCalls) {
      const result = await runToolCall(call);
      history.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
    }
  }
  throw new Error(`LLM still asking for tools after ${MAX_TOOL_ROUNDS} rounds`);
}
