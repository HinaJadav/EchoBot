import { checkOk } from "./http.js";
import type {
  ChatMessage,
  LanguageModel,
  LlmReply,
  Tool,
} from "./providers.js";
import { SseReader } from "./sse.js";
import { StreamAccumulator } from "./stream-reply.js";

// Any OpenAI-compatible chat API (Sarvam, OpenAI, Groq, Gemini's compat endpoint...).
// Changing provider = changing LLM_BASE_URL / LLM_MODEL, not code.
export class OpenAiCompatibleLlm implements LanguageModel {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(baseUrl: string, apiKey: string, model: string) {
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.model = model;
  }

  async chat(
    messages: ChatMessage[],
    tools: Tool[],
    onText: (piece: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmReply> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: messages,
      max_tokens: 300, // a spoken reply is short; caps cost and time
      stream: true, // tokens as they are made (SSE), not one JSON at the end
    };
    if (tools.length > 0) {
      body.tools = tools;
      body.tool_choice = "auto"; // the model decides: answer, or ask for a tool
    }
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      // Abort closes the connection: fetch, or the for-await below, rejects at once.
      signal: signal,
    });
    await checkOk(res, "LLM");
    if (res.body === null) {
      throw new Error("LLM response has no body");
    }
    const sse = new SseReader();
    const reply = new StreamAccumulator();
    // for await over the body: one network chunk at a time, as it arrives.
    for await (const bytes of res.body) {
      for (const data of sse.push(bytes)) {
        if (data === "[DONE]") {
          return reply.result();
        }
        const piece = reply.add(parseChunk(data));
        if (piece !== "") {
          onText(piece);
        }
      }
    }
    // Stream ended without [DONE]: keep what we got (some APIs skip it).
    return reply.result();
  }
}

function parseChunk(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    throw new Error(`LLM stream: bad JSON chunk ${data.slice(0, 80)}`);
  }
}
