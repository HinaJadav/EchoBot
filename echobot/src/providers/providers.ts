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

// Streaming STT: audio goes out while the caller is still speaking, so after they
// stop, only the last bit is left to process. One SttStream per utterance.
export interface SttStream {
  send(pcm: Int16Array): void; // next audio of this utterance, in order
  finish(): Promise<Transcript>; // speech ended: resolves with the final transcript
  close(): void; // not needed any more (call ended): drop it
}

export interface StreamingSpeechToText {
  open(): SttStream;
}

// signal (all three below): barge-in aborts it, and the call must stop at once
// (rejects), so no more tokens are paid for and no more audio is made.
export interface TextToSpeech {
  // Returns PCM16 mono 16 kHz, the pipeline's format.
  synthesize(
    text: string,
    lang: Lang,
    signal?: AbortSignal,
  ): Promise<Int16Array>;
}

// Same job, but audio comes out in chunks while TTS is still generating the rest:
// the caller hears the start of a sentence before its end exists.
export interface StreamingTextToSpeech {
  // onAudio: each chunk, PCM16 mono 16 kHz, in order. Resolves when the text is done.
  stream(
    text: string,
    lang: Lang,
    onAudio: (pcm: Int16Array) => void,
    signal?: AbortSignal,
  ): Promise<void>;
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
  // Streams: onText gets each new piece of reply text as it arrives (so TTS can start
  // early). Resolves with the whole reply once the stream ends.
  chat(
    messages: ChatMessage[],
    tools: Tool[],
    onText: (piece: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmReply>;
}
