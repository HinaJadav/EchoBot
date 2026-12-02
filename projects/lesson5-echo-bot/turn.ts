// turn.ts: sentence splitting + the LLM tool-calling loop
import { ChatMessage, LanguageModel, Tool, ToolCall } from "./providers";

// ---------- Sentence splitter: tokens in, complete sentences out ----------
export class SentenceSplitter {
  private buf = "";
  // . ! ? or the Devanagari/Gujarati full stop ।, then a space
  private static END = /[.!?।]["')\]]?\s/g;
  private static MIN = 12; // shorter pieces ("Dr.", "10.") are joined with what follows

  push(token: string): string[] {
    this.buf += token;
    const out: string[] = [];
    const re = SentenceSplitter.END;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(this.buf))) {
      const end = m.index + m[0].length;
      const sentence = this.buf.slice(0, end).trim();
      if (sentence.length < SentenceSplitter.MIN) continue; // too short: keep looking further on
      out.push(sentence);
      this.buf = this.buf.slice(end);
      re.lastIndex = 0;                                    // search the rest from its start
    }
    return out;
  }

  flush(): string | null {           // call when the LLM is done: whatever is left is the last sentence
    const rest = this.buf.trim();
    this.buf = "";
    return rest || null;
  }
}

// ---------- Fake backend tools (Phase 1 replaces these with real API calls) ----------
export const tools: Tool[] = [
  {
    type: "function",
    function: {
      name: "getClinicInfo",
      description: "Get the clinic's opening hours, address and doctor names. Use for any question about timings, location or doctors.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
];

export async function callBackendTool(name: string, args: any): Promise<object> {
  if (name === "getClinicInfo") {
    return {
      name: "Shree Clinic",
      hours: "Mon–Sat 10:00–13:00 and 17:00–20:00, Sunday closed",
      address: "Jodhpur Cross Road, Satellite, Ahmedabad",
      doctors: ["Dr. Mehta (general physician)"],
    };
  }
  return { error: `unknown tool ${name}` };
}

// ---------- One conversational turn ----------
export async function runTurn(
  history: ChatMessage[],
  llm: LanguageModel,
  say: (sentence: string) => void,
  signal?: AbortSignal,
) {
  while (true) {
    const splitter = new SentenceSplitter();
    let text = "";
    const toolCalls: ToolCall[] = [];

    for await (const ev of llm.stream(history, tools, signal)) {
      if (ev.type === "token") {
        text += ev.text;
        for (const s of splitter.push(ev.text)) say(s);   // speak each sentence as soon as it's complete
      }
      if (ev.type === "tool_call") toolCalls.push(ev.call);
    }
    const last = splitter.flush();
    if (last) say(last);

    history.push({ role: "assistant", content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
    if (toolCalls.length === 0) return;                    // normal reply: the turn is finished

    for (const call of toolCalls) {                        // the model asked for data: our code fetches it
      let args = {};
      try { args = JSON.parse(call.function.arguments || "{}"); } catch { /* bad JSON: treat as no args */ }
      const result = await callBackendTool(call.function.name, args);
      history.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
    // loop again: the model now phrases the tool result for the caller
  }
}
