import { checkOk } from "./http.js";
import type {
  ChatMessage,
  LanguageModel,
  LlmReply,
  Tool,
  ToolCall,
} from "./providers.js";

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

  async chat(messages: ChatMessage[], tools: Tool[]): Promise<LlmReply> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: messages,
      max_tokens: 300, // a spoken reply is short; caps cost and time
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
    });
    await checkOk(res, "LLM");
    return parseChatResponse(await res.json());
  }
}

// Pure: OpenAI response JSON → text + tool calls.
export function parseChatResponse(json: unknown): LlmReply {
  const body = json as {
    choices?: { message?: { content?: unknown; tool_calls?: unknown } }[];
  };
  // Guard: an empty choices array must give a clear error, not "cannot read 'message'".
  const message = body.choices?.[0]?.message;
  if (message === undefined) {
    throw new Error("LLM response has no choices[0].message");
  }
  let text = "";
  if (typeof message.content === "string") {
    text = message.content;
  }
  const toolCalls: ToolCall[] = [];
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls as ToolCall[]) {
      toolCalls.push({
        id: call.id,
        type: "function",
        function: {
          name: call.function.name,
          arguments: call.function.arguments ?? "",
        },
      });
    }
  }
  return { text: text.trim(), toolCalls: toolCalls };
}
