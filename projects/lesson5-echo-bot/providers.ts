// providers.ts: one interface per service, one adapter per provider
import { readFileSync } from "fs";
import { wavBytes } from "./audio";

export type Lang = "gu-IN" | "hi-IN" | "en-IN";

// ================= Interfaces (what the rest of the app depends on) =================
export interface SpeechToText {
  transcribe(pcm16k: Int16Array, lang: Lang | "unknown"): Promise<{ text: string; lang: string | null }>;
}
export interface TextToSpeech {
  synthesize(text: string, lang: Lang, voice: string): Promise<Int16Array>; // PCM16 at 16 kHz
}
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type Tool = {
  type: "function";
  function: { name: string; description: string; parameters: object };
};
export type LlmEvent =
  | { type: "token"; text: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "done" };
export interface LanguageModel {
  stream(messages: ChatMessage[], tools: Tool[], signal?: AbortSignal): AsyncIterable<LlmEvent>;
}

// ================= Helpers =================
const SARVAM = process.env.SARVAM_BASE_URL ?? "https://api.sarvam.ai";

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in .env`);
  return v;
}

async function checkOk(res: Response, what: string) {
  if (!res.ok) throw new Error(`${what} failed: HTTP ${res.status} ${await res.text()}`);
}

// Read the PCM samples out of a WAV file (skips the header, whatever its size)
export function readWav(path: string): { samples: Int16Array; sampleRate: number } {
  return parseWav(readFileSync(path));
}
export function parseWav(b: Buffer): { samples: Int16Array; sampleRate: number } {
  if (b.toString("ascii", 0, 4) !== "RIFF") throw new Error("not a WAV file");
  let sampleRate = 0;
  let p = 12;
  while (p + 8 <= b.length) {
    const id = b.toString("ascii", p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (id === "fmt ") sampleRate = b.readUInt32LE(p + 12);
    if (id === "data") {
      const bytes = new Uint8Array(b.subarray(p + 8, Math.min(p + 8 + size, b.length)));
      return { samples: new Int16Array(bytes.buffer, 0, bytes.length >> 1), sampleRate };
    }
    p += 8 + size + (size % 2); // chunks are padded to an even size
  }
  throw new Error("no data chunk in WAV");
}

// ================= Sarvam STT (REST, one utterance at a time) =================
export class SarvamStt implements SpeechToText {
  private key = requireEnv("SARVAM_API_KEY");

  async transcribe(pcm16k: Int16Array, lang: Lang | "unknown") {
    const form = new FormData();
    const wav = new Uint8Array(wavBytes(pcm16k, 16000)); // plain bytes (TypeScript won't accept a Buffer here)
    form.append("file", new Blob([wav], { type: "audio/wav" }), "utterance.wav");
    form.append("model", "saaras:v4");
    form.append("mode", "transcribe");     // try "codemix" for Gujarati/Hindi mixed with English
    form.append("language_code", lang);    // "unknown" = auto-detect

    const res = await fetch(`${SARVAM}/speech-to-text`, {
      method: "POST",
      headers: { "api-subscription-key": this.key }, // no Content-Type: fetch sets the multipart boundary
      body: form,
    });
    await checkOk(res, "STT");
    const json: any = await res.json();
    return { text: json.transcript as string, lang: json.language_code as string | null };
  }
}

// ================= Sarvam TTS (REST) =================
export class SarvamTts implements TextToSpeech {
  private key = requireEnv("SARVAM_API_KEY");

  async synthesize(text: string, lang: Lang, voice: string): Promise<Int16Array> {
    const res = await fetch(`${SARVAM}/text-to-speech`, {
      method: "POST",
      headers: { "api-subscription-key": this.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        language_code: lang,
        model: "bulbul:v3",
        speaker: voice,
        speech_sample_rate: 16000,   // match our pipeline (use 8000 for phone calls later)
        output_audio_codec: "wav",   // WAV: the header confirms the real sample rate
      }),
    });
    await checkOk(res, "TTS");
    const json: any = await res.json();
    const parts = (json.audios as string[]).map((b64) => {
      const { samples, sampleRate } = parseWav(Buffer.from(b64, "base64"));
      if (sampleRate !== 16000) throw new Error(`TTS returned ${sampleRate} Hz, expected 16000`);
      return samples;
    });
    return concat(parts);
  }
}

export function concat(parts: Int16Array[]): Int16Array {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ================= LLM: any OpenAI-compatible chat API (Sarvam v2, OpenAI, Gemini, Groq…) =================
export class OpenAiCompatibleLlm implements LanguageModel {
  private url = requireEnv("LLM_BASE_URL").replace(/\/$/, "") + "/chat/completions";
  private key = requireEnv("LLM_API_KEY");
  private model = requireEnv("LLM_MODEL");

  async *stream(messages: ChatMessage[], tools: Tool[], signal?: AbortSignal): AsyncIterable<LlmEvent> {
    const body: any = { model: this.model, messages, stream: true, max_tokens: 300 };
    if (tools.length) { body.tools = tools; body.tool_choice = "auto"; }
    if (this.model.startsWith("sarvam")) body.reasoning_effort = null; // thinking off = faster replies

    const res = await fetch(this.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    await checkOk(res, "LLM");

    // Tool calls arrive in pieces: collect them by index until the stream ends
    const calls: { id: string; name: string; args: string }[] = [];

    for await (const data of sseEvents(res.body!)) {
      if (data === "[DONE]") break;
      const chunk = JSON.parse(data);
      const delta = chunk.choices?.[0]?.delta;    // the last chunk may have no choices
      if (!delta) continue;
      if (delta.content) yield { type: "token", text: delta.content };
      for (const tc of delta.tool_calls ?? []) {
        const c = (calls[tc.index ?? 0] ??= { id: "", name: "", args: "" });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
    }
    for (const c of calls) {
      if (c) yield { type: "tool_call", call: { id: c.id, type: "function", function: { name: c.name, arguments: c.args } } };
    }
    yield { type: "done" };
  }
}

// Server-Sent Events: the body is lines like "data: {...}" separated by blank lines
async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of body as any as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
}
