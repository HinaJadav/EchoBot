import type { LlmReply, ToolCall } from "./providers.js";

// One piece of a tool call, as it streams (OpenAI format):
//   {"index":0,"id":"call_1","function":{"name":"getClinicInfo","arguments":""}}
//   {"index":0,"function":{"arguments":"{\"topic\""}}
//   {"index":0,"function":{"arguments":":\"hours\"}"}}
type ToolCallPiece = {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
};

// Builds the whole reply from streamed chunks: text pieces are joined, tool-call
// pieces are joined per index. Pure: no HTTP, so every rule here has a test.
export class StreamAccumulator {
  private text = "";
  private readonly calls: ToolCall[] = [];

  // Adds one parsed chunk. Returns the new reply text in it ("" if none), so the
  // caller can start speaking before the stream ends.
  add(chunk: unknown): string {
    const body = chunk as {
      error?: { message?: string };
      choices?: {
        delta?: { content?: unknown; tool_calls?: unknown };
      }[];
    };
    // Some APIs report a failure inside the stream, after "200 OK".
    if (body.error) {
      throw new Error(`LLM stream error: ${body.error.message ?? "unknown"}`);
    }
    // Guard: the last chunk can be usage only, with "choices": [].
    const delta = body.choices?.[0]?.delta;
    if (delta === undefined) {
      return "";
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const piece of delta.tool_calls as ToolCallPiece[]) {
        this.addToolPiece(piece);
      }
    }
    if (typeof delta.content === "string") {
      this.text += delta.content;
      return delta.content;
    }
    return "";
  }

  private addToolPiece(piece: ToolCallPiece): void {
    const index = piece.index ?? 0;
    let call = this.calls[index];
    if (call === undefined) {
      call = {
        id: "",
        type: "function",
        function: { name: "", arguments: "" },
      };
      this.calls[index] = call;
    }
    if (piece.id) {
      call.id = piece.id;
    }
    // The name comes whole in the first piece (some APIs repeat it): set, don't join.
    if (piece.function?.name) {
      call.function.name = piece.function.name;
    }
    // arguments is a JSON string cut into pieces: join them all, parse only at the end.
    if (piece.function?.arguments) {
      call.function.arguments += piece.function.arguments;
    }
  }

  result(): LlmReply {
    // filter: an index the API skipped would leave a hole in the array.
    const toolCalls = this.calls.filter((call) => call !== undefined);
    return { text: this.text.trim(), toolCalls: toolCalls };
  }
}
