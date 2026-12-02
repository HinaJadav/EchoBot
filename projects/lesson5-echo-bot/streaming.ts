// streaming.ts: Sarvam streaming STT and streaming TTS over WebSockets
import WebSocket from "ws";
import { Lang } from "./providers";

const WSS = process.env.SARVAM_WS_URL ?? "wss://api.sarvam.ai";

// ======================= Streaming STT =======================
// Open when the caller starts speaking, write audio while they talk,
// finish() when they stop: the transcript is almost ready by then.
export class SttStream {
  private ws: WebSocket;
  private queue: string[] = [];          // messages waiting for the connection to open
  private texts: string[] = [];          // transcripts received so far for this utterance
  private lang: string | null = null;
  private afterFlush?: () => void;       // resolves finish() when the flushed transcript arrives
  private failed: Error | null = null;

  constructor(key: string, lang: Lang | "unknown") {
    const params = new URLSearchParams({
      model: "saaras:v4",
      mode: "transcribe",
      "language-code": lang,
      sample_rate: "16000",
      input_audio_codec: "pcm_s16le",    // we send raw PCM16, not WAV files
      flush_signal: "true",              // allow {"type":"flush"} to force the final transcript
    });
    this.ws = new WebSocket(`${WSS}/speech-to-text/ws?${params}`, {
      headers: { "Api-Subscription-Key": key },
    });
    this.ws.on("open", () => {
      for (const m of this.queue) this.ws.send(m);
      this.queue = [];
    });
    this.ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "data") {
        if (msg.data.transcript) this.texts.push(msg.data.transcript);
        if (msg.data.language_code) this.lang = msg.data.language_code;
        this.afterFlush?.();
      } else if (msg.type === "error") {
        this.failed = new Error(`STT stream: ${JSON.stringify(msg.data)}`);
        this.afterFlush?.();
      }
    });
    this.ws.on("error", (e) => { this.failed = e as Error; this.afterFlush?.(); });
    this.ws.on("close", (code) => {      // the server hung up on us before we were done
      if (!this.closedByUs && !this.failed) this.failed = new Error(`STT stream closed by server (code ${code})`);
      this.afterFlush?.();
    });
  }
  private closedByUs = false;

  private send(obj: object) {
    const s = JSON.stringify(obj);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(s);
    else if (this.ws.readyState === WebSocket.CONNECTING) this.queue.push(s);
  }

  write(pcm16k: Int16Array) {
    const bytes = Buffer.from(pcm16k.buffer, pcm16k.byteOffset, pcm16k.byteLength);
    this.send({ audio: { data: bytes.toString("base64"), sample_rate: "16000", encoding: "audio/wav" } });
  }

  // Ask for the final transcript and wait for it (or give up after timeoutMs)
  async finish(timeoutMs = 2000): Promise<{ text: string; lang: string | null }> {
    if (this.failed) { this.close(); throw this.failed; }   // already broken: fall back at once
    const done = new Promise<void>((resolve) => {
      this.afterFlush = resolve;
      setTimeout(resolve, timeoutMs);
    });
    this.send({ type: "flush" });
    await done;
    this.close();
    if (this.texts.length) return { text: this.texts.join(" ").trim(), lang: this.lang };
    throw this.failed ?? new Error("STT stream: no transcript before timeout");
  }

  close() {
    this.closedByUs = true;
    if (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN) this.ws.terminate();
  }
}

// ======================= Streaming TTS =======================
// One connection per reply. Send sentences as the LLM writes them;
// audio chunks come back while later sentences are still being written.
export class TtsStream {
  private ws: WebSocket;
  private queue: string[] = [];
  private flushes = 0;                   // how many flushes we sent
  private finals = 0;                    // how many "final" events came back
  private leftover: Buffer | null = null; // half a sample split across chunks
  private onFinal?: () => void;
  private cancelled = false;

  constructor(
    key: string,
    model: string,
    lang: Lang,
    voice: string,
    private onAudio: (pcm16k: Int16Array) => void,
    onError: (e: Error) => void,
  ) {
    this.ws = new WebSocket(`${WSS}/text-to-speech/ws?model=${model}&send_completion_event=true`, {
      headers: { "Api-Subscription-Key": key },
    });
    // the config message must be the first message
    this.queue.push(JSON.stringify({
      type: "config",
      data: {
        language_code: lang,
        speaker: voice,
        speech_sample_rate: 16000,
        output_audio_codec: "linear16", // raw PCM16: no decoding needed
        min_buffer_size: 30,            // smallest allowed: start speaking sooner
      },
    }));
    this.ws.on("open", () => {
      for (const m of this.queue) this.ws.send(m);
      this.queue = [];
    });
    this.ws.on("message", (raw) => {
      if (this.cancelled) return;
      const msg = JSON.parse(raw.toString());
      if (msg.type === "audio") this.handleAudio(Buffer.from(msg.data.audio, "base64"));
      else if (msg.type === "event" && msg.data?.event_type === "final") {
        this.finals++;
        if (this.finals >= this.flushes) this.onFinal?.();
      } else if (msg.type === "error") onError(new Error(`TTS stream: ${JSON.stringify(msg.data)}`));
    });
    this.ws.on("error", (e) => { if (!this.cancelled) onError(e as Error); });
  }

  private handleAudio(bytes: Buffer) {
    if (this.leftover) { bytes = Buffer.concat([this.leftover, bytes]); this.leftover = null; }
    if (bytes.length % 2) { this.leftover = bytes.subarray(bytes.length - 1); bytes = bytes.subarray(0, bytes.length - 1); }
    if (!bytes.length) return;
    const copy = new Uint8Array(bytes);  // aligned copy (Lesson 1)
    this.onAudio(new Int16Array(copy.buffer, 0, copy.length >> 1));
  }

  private send(obj: object) {
    const s = JSON.stringify(obj);
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(s);
    else if (this.ws.readyState === WebSocket.CONNECTING) this.queue.push(s);
  }

  speak(sentence: string) {
    this.send({ type: "text", data: { text: sentence } });
    this.send({ type: "flush" });        // synthesize this sentence now, don't wait for more text
    this.flushes++;
  }

  // Resolves when every sentence sent so far has been fully synthesized
  finish(timeoutMs = 15000): Promise<void> {
    return new Promise((resolve) => {
      const end = () => { this.close(); resolve(); };
      if (this.flushes === 0 || this.finals >= this.flushes) return end();
      this.onFinal = end;
      setTimeout(end, timeoutMs);
    });
  }

  cancel() { this.cancelled = true; this.close(); }

  private close() {
    if (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN) this.ws.terminate();
  }
}
