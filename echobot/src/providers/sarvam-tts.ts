import { SAMPLE_RATE } from "../audio/pcm.js";
import { decodeWav } from "../audio/wav.js";
import { checkOk } from "./http.js";
import type { Lang, TextToSpeech } from "./providers.js";

// Sarvam TTS, REST: text in, base64 WAV(s) out.
export class SarvamTts implements TextToSpeech {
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

  async synthesize(
    text: string,
    lang: Lang,
    signal?: AbortSignal,
  ): Promise<Int16Array> {
    const res = await fetch(`${this.baseUrl}/text-to-speech`, {
      method: "POST",
      headers: {
        "api-subscription-key": this.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: text,
        language_code: lang,
        model: "bulbul:v3",
        speaker: this.speaker,
        pace: this.pace[lang], // per language: 1.0 sounds slower in Gujarati than in English
        // Ask for our pipeline's rate. The default is 22050: played as 16 kHz it sounds slow and deep.
        speech_sample_rate: SAMPLE_RATE,
        output_audio_codec: "wav", // WAV header lets us check the rate we really got
      }),
      signal: signal, // barge-in: drop the request, we won't play its audio
    });
    await checkOk(res, "TTS");
    return parseTtsResponse(await res.json());
  }
}

// Pure: base64 WAV pieces → one PCM16 16 kHz array.
export function parseTtsResponse(json: unknown): Int16Array {
  const body = json as { audios?: unknown };
  if (!Array.isArray(body.audios) || body.audios.length === 0) {
    throw new Error("TTS response has no audios");
  }
  const parts: Int16Array[] = [];
  let total = 0;
  for (const b64 of body.audios) {
    const wav = decodeWav(Buffer.from(String(b64), "base64"));
    // Fail loudly: a wrong rate would play at the wrong speed, silently.
    if (wav.sampleRate !== SAMPLE_RATE) {
      throw new Error(
        `TTS returned ${wav.sampleRate} Hz, expected ${SAMPLE_RATE}`,
      );
    }
    parts.push(wav.samples);
    total += wav.samples.length;
  }
  const out = new Int16Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
