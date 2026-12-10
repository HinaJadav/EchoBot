import { SAMPLE_RATE } from "../audio/pcm.js";
import { encodeWav } from "../audio/wav.js";
import { checkOk, toLang } from "./http.js";
import type { SpeechToText, Transcript } from "./providers.js";

// Sarvam STT, REST: send one utterance as a WAV file, get the whole transcript back.
export class SarvamStt implements SpeechToText {
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
  }

  async transcribe(pcm: Int16Array): Promise<Transcript> {
    // The API wants a file, so wrap the raw PCM in a WAV header (it tells them 16 kHz).
    const wav = new Uint8Array(encodeWav(pcm, SAMPLE_RATE));
    const form = new FormData();
    form.append("file", new Blob([wav], { type: "audio/wav" }), "utt.wav");
    form.append("model", "saaras:v4");
    form.append("language_code", "unknown"); // auto-detect: caller may switch language

    const res = await fetch(`${this.baseUrl}/speech-to-text`, {
      method: "POST",
      // No Content-Type here: fetch sets "multipart/form-data; boundary=..." itself.
      headers: { "api-subscription-key": this.apiKey },
      body: form,
    });
    await checkOk(res, "STT");
    return parseSttResponse(await res.json());
  }
}

// Pure, so it can be tested without HTTP.
export function parseSttResponse(json: unknown): Transcript {
  const body = json as { transcript?: unknown; language_code?: unknown };
  if (typeof body.transcript !== "string") {
    throw new Error("STT response has no transcript");
  }
  return { text: body.transcript.trim(), lang: toLang(body.language_code) };
}
