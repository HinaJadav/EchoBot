// One interface per service. Session and turn logic depend only on these, never on
// Sarvam/OpenAI directly, so a provider can be swapped by writing one new adapter class.

// Languages the clinic bot speaks (BCP-47, as Sarvam names them).
export type Lang = "gu-IN" | "hi-IN" | "en-IN";

export type Transcript = {
  text: string;
  lang: Lang | null; // null = STT detected a language we don't speak, or none
};

export interface SpeechToText {
  // pcm: one utterance, PCM16 mono 16 kHz.
  transcribe(pcm: Int16Array): Promise<Transcript>;
}

export interface TextToSpeech {
  // Returns PCM16 mono 16 kHz, the pipeline's format.
  synthesize(text: string, lang: Lang): Promise<Int16Array>;
}

// OpenAI chat format: the de-facto standard most LLM APIs accept.
export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string }; // arguments = JSON *string*
};

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export type Tool = {
  type: "function";
  function: { name: string; description: string; parameters: object };
};

// One LLM answer: either text for the caller, or tool calls it wants us to run (or both).
export type LlmReply = {
  text: string;
  toolCalls: ToolCall[];
};

export interface LanguageModel {
  // Phase C: one request, whole answer at once. Phase D adds streaming.
  chat(messages: ChatMessage[], tools: Tool[]): Promise<LlmReply>;
}
