import { WebSocket } from "ws";
import { PcmBytesJoiner, SAMPLE_RATE } from "../audio/pcm.js";
import { toWsUrl } from "./http.js";
import type { Lang, StreamingTextToSpeech } from "./providers.js";

// If "final" never comes (server stuck), give up so the turn can go on.
const FINAL_TIMEOUT_MS = 15000;

// Sarvam TTS over WebSocket (docs.sarvam.ai, text-to-speech/streaming-api/web-socket):
//   we send:  config → text → flush
//   we get:   audio (base64), audio, ... then event "final"
// One socket per sentence: "final" then clearly means "this sentence is done", and
// barge-in stops generation by closing it (the API has no cancel message).
export class SarvamTtsStream implements StreamingTextToSpeech {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly speaker: string;
  private readonly pace: Record<Lang, number>;

  constructor(
    baseUrl: string,
    apiKey: string,
    speaker: string,
    pace: Record<Lang, number>,
  ) {
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.speaker = speaker;
    this.pace = pace;
  }

  stream(
    text: string,
    lang: Lang,
    onAudio: (pcm: Int16Array) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error("TTS stream stopped (barge-in)"));
        return;
      }
      // model goes in the URL (a "model" inside config is ignored);
      // send_completion_event=true, or the server never says "final".
      const url = `${toWsUrl(this.baseUrl)}/text-to-speech/ws?model=bulbul:v3&send_completion_event=true`;
      // Node can set headers on a WebSocket (browsers can't). A ?key= query is rejected.
      const socket = new WebSocket(url, {
        headers: { "api-subscription-key": this.apiKey },
      });
      const joiner = new PcmBytesJoiner();

      // Settles the promise exactly once, whichever comes first: final, error, close, timeout.
      let settled = false;
      const finish = (err: Error | null) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        socket.close();
        if (err === null) {
          resolve();
        } else {
          reject(err);
        }
      };
      const timer = setTimeout(
        () =>
          finish(
            new Error(`TTS stream: no "final" after ${FINAL_TIMEOUT_MS} ms`),
          ),
        FINAL_TIMEOUT_MS,
      );
      // Barge-in: closing the socket is how we stop Sarvam generating (no cancel
      // message exists). finish() closes it; the mock stops sending once it's closed.
      const onAbort = () => finish(new Error("TTS stream stopped (barge-in)"));
      signal?.addEventListener("abort", onAbort);

      socket.on("open", () => {
        socket.send(
          JSON.stringify({
            type: "config",
            data: {
              language_code: lang,
              speaker: this.speaker,
              pace: this.pace[lang], // per language, see config.ts ttsPace
              speech_sample_rate: SAMPLE_RATE, // default is 22050
              // linear16 = raw PCM16, no header, no decoding. Default mp3 would be noise to us.
              output_audio_codec: "linear16",
            },
          }),
        );
        socket.send(JSON.stringify({ type: "text", data: { text: text } }));
        // Without flush, text shorter than min_buffer_size (50 chars) just waits.
        socket.send(JSON.stringify({ type: "flush" }));
      });

      socket.on("message", (data) => {
        let event: TtsEvent;
        try {
          event = parseTtsEvent(data.toString());
        } catch (err) {
          finish(err as Error);
          return;
        }
        if (settled) {
          return; // arrived after barge-in or an error: must not be played
        }
        if (event.kind === "audio") {
          const pcm = joiner.push(event.bytes);
          if (pcm.length > 0) {
            onAudio(pcm);
          }
        } else if (event.kind === "final") {
          finish(null);
        } else if (event.kind === "error") {
          finish(new Error(`TTS stream failed: ${event.message}`));
        }
      });

      // Bad key → HTTP 403 on the handshake → ws emits "error" ("Unexpected server response: 403").
      socket.on("error", (err) => finish(err));
      socket.on("close", () =>
        finish(new Error('TTS stream closed before "final"')),
      );
    });
  }
}

export type TtsEvent =
  | { kind: "audio"; bytes: Buffer }
  | { kind: "final" }
  | { kind: "error"; message: string }
  | { kind: "other" };

// Pure: one server message → what it means for us.
export function parseTtsEvent(text: string): TtsEvent {
  const msg = JSON.parse(text) as {
    type?: string;
    data?: {
      audio?: string;
      content_type?: string;
      event_type?: string;
      message?: string;
    };
  };
  if (msg.type === "audio") {
    // Raw PCM has no header, so we can't check its rate like a WAV. At least check
    // it IS raw PCM: mp3 bytes played as PCM = loud static, silently.
    const type = msg.data?.content_type;
    if (type !== "audio/pcm") {
      throw new Error(`TTS stream sent ${type}, expected audio/pcm`);
    }
    return {
      kind: "audio",
      bytes: Buffer.from(msg.data?.audio ?? "", "base64"),
    };
  }
  if (msg.type === "event" && msg.data?.event_type === "final") {
    return { kind: "final" };
  }
  if (msg.type === "error") {
    return { kind: "error", message: msg.data?.message ?? "unknown" };
  }
  return { kind: "other" };
}
