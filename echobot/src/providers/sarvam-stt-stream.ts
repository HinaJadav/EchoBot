import { WebSocket } from "ws";
import { SAMPLE_RATE } from "../audio/pcm.js";
import { toLang, toWsUrl } from "./http.js";
import type {
  StreamingSpeechToText,
  SttStream,
  Transcript,
} from "./providers.js";

// After speech_end, how long we wait for the final transcript before giving up and
// using REST. Too short = REST every time; too long = silence while we wait.
const FINAL_TIMEOUT_MS = 4000;

// Sarvam realtime STT over WebSocket (docs.sarvam.ai, speech-to-text/realtime-streaming).
// endpointing=manual: OUR VAD decides when a sentence starts and ends, we just tell
// Sarvam (speech_start / speech_end). One socket per utterance: opened at our
// speech_start, closed after its final transcript.
export class SarvamSttStream implements StreamingSpeechToText {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
  }

  open(): SttStream {
    const params = new URLSearchParams({
      language_code: "auto", // caller may switch language; final says which one
      model: "saaras:v4",
      endpointing: "manual",
      encoding: "linear16",
      sample_rate: String(SAMPLE_RATE),
    });
    const url = `${toWsUrl(this.baseUrl)}/speech-to-text-realtime/ws?${params}`;
    return new SarvamSttSession(url, this.apiKey);
  }
}

class SarvamSttSession implements SttStream {
  private readonly socket: WebSocket;
  // Audio arrives before the socket is open (handshake takes a round trip): queue it.
  private pending: string[] = [];
  private result: Transcript | null = null;
  private failure: Error | null = null;
  // Set once finish() is waiting; result/failure arriving later go straight to it.
  private waiter: {
    resolve: (t: Transcript) => void;
    reject: (e: Error) => void;
  } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(url: string, apiKey: string) {
    this.socket = new WebSocket(url, {
      headers: { "api-subscription-key": apiKey },
    });
    this.sendJson({ event: "speech_start" }); // queued until open
    this.socket.on("open", () => {
      for (const msg of this.pending) {
        this.socket.send(msg);
      }
      this.pending = [];
    });
    this.socket.on("message", (data) => {
      let event: SttEvent;
      try {
        event = parseSttEvent(data.toString());
      } catch (err) {
        this.settle(err as Error, null); // not JSON, or a final without text
        return;
      }
      if (event.kind === "final") {
        this.settle(null, event.transcript);
      } else if (event.kind === "error") {
        this.settle(new Error(`STT stream failed: ${event.message}`), null);
      }
    });
    // Bad key: HTTP 403 on the handshake → "error" ("Unexpected server response: 403").
    this.socket.on("error", (err) => this.settle(err, null));
    this.socket.on("close", () =>
      this.settle(
        new Error("STT stream closed before the final transcript"),
        null,
      ),
    );
  }

  send(pcm: Int16Array): void {
    // Exactly this array's bytes (it may be a view into a bigger buffer).
    const bytes = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    this.sendJson({ event: "audio_input", audio: bytes.toString("base64") });
  }

  finish(): Promise<Transcript> {
    this.sendJson({ event: "speech_end" }); // Sarvam: finalize this utterance now
    return new Promise((resolve, reject) => {
      if (this.result !== null) {
        resolve(this.result);
        return;
      }
      if (this.failure !== null) {
        reject(this.failure); // failed while the caller was still speaking
        return;
      }
      this.waiter = { resolve: resolve, reject: reject };
      this.timer = setTimeout(
        () =>
          this.settle(
            new Error(
              `STT stream: no final transcript after ${FINAL_TIMEOUT_MS} ms`,
            ),
            null,
          ),
        FINAL_TIMEOUT_MS,
      );
    });
  }

  close(): void {
    this.settle(new Error("STT stream closed by us"), null);
  }

  private sendJson(msg: object): void {
    if (this.failure !== null || this.result !== null) {
      return; // stream is over: drop it
    }
    const text = JSON.stringify(msg);
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(text);
    } else {
      this.pending.push(text);
    }
  }

  // Ends the stream exactly once, with a transcript or an error.
  private settle(err: Error | null, transcript: Transcript | null): void {
    if (this.result !== null || this.failure !== null) {
      return;
    }
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    if (transcript !== null) {
      this.result = transcript;
      // Polite goodbye: Sarvam bills by audio, and "end" stops the session cleanly.
      this.socket.send(JSON.stringify({ event: "end" }));
    } else {
      this.failure = err;
    }
    this.socket.close();
    if (this.waiter !== null) {
      if (transcript !== null) {
        this.waiter.resolve(transcript);
      } else {
        this.waiter.reject(err as Error);
      }
    }
  }
}

export type SttEvent =
  | { kind: "final"; transcript: Transcript }
  | { kind: "error"; message: string }
  | { kind: "other" };

// Pure: one server message → what it means for us. Partials, vad.*, session.* are ignored.
export function parseSttEvent(text: string): SttEvent {
  const msg = JSON.parse(text) as {
    event?: string;
    text?: unknown;
    language?: unknown;
    code?: string;
    message?: string;
    is_fatal?: boolean;
  };
  if (msg.event === "transcript.final") {
    if (typeof msg.text !== "string") {
      throw new Error("transcript.final has no text");
    }
    return {
      kind: "final",
      transcript: { text: msg.text.trim(), lang: toLang(msg.language) },
    };
  }
  // Non-fatal errors (e.g. chunk_too_large) keep the session open: not the end.
  if (msg.event === "error" && msg.is_fatal !== false) {
    return { kind: "error", message: `${msg.code}: ${msg.message}` };
  }
  return { kind: "other" };
}
