// Fake Sarvam STT/TTS + OpenAI-compatible LLM. Lets us build and test every step
// with no real key and no cost. It checks requests the way the real APIs do
// (key, multipart file, sample rate) and fails with the same error shape.
import http from "node:http";
import { decodeWav, encodeWav } from "../audio/wav.js";

export const MOCK_KEY = "mock-key";

// STT answers in this order, then repeats. Turn 3 only works if turn 1 is in the history.
export const MOCK_TRANSCRIPTS = [
  "Hello, my name is Hina.",
  "What time do you open?",
  "What is my name?",
];

const TTS_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000];

type Json = Record<string, unknown>;

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

// Same shape as Sarvam's errors: {"error":{"message","code"}}.
function sendError(
  res: http.ServerResponse,
  status: number,
  code: string,
  message: string,
) {
  sendJson(res, status, { error: { message: message, code: code } });
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

// A 300 Hz tone, ~60 ms per character: "speech" you can hear and measure.
function tone(text: string, rate: number): Int16Array {
  const seconds = Math.min(0.06 * text.length, 5);
  const samples = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.round(8000 * Math.sin((2 * Math.PI * 300 * i) / rate));
  }
  return samples;
}

// ---------------- LLM: decides from the last message, like a tiny scripted model ----------------
export function mockLlmReply(messages: Json[]): Json {
  const last = messages[messages.length - 1];
  if (last.role === "tool") {
    // Second round of a tool loop: phrase the tool result for the caller.
    const result = JSON.parse(String(last.content)) as Json;
    if (result.error) {
      return { role: "assistant", content: "Sorry, I could not find that." };
    }
    return { role: "assistant", content: `We are open ${result.hours}.` };
  }
  const text = String(last.content);
  if (/time|open|hours/i.test(text)) {
    return {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "getClinicInfo", arguments: '{"topic":"hours"}' },
        },
      ],
    };
  }
  if (/what is my name/i.test(text)) {
    // Proves history: the name is only in an earlier user message.
    for (const m of messages) {
      const found = /my name is (\w+)/i.exec(String(m.content));
      if (m.role === "user" && found) {
        return { role: "assistant", content: `Your name is ${found[1]}.` };
      }
    }
    return { role: "assistant", content: "I don't know your name yet." };
  }
  return { role: "assistant", content: `You said: ${text}` };
}

export function createMockServer(log: (line: string) => void): http.Server {
  let sttCount = 0;
  return http.createServer(async (req, res) => {
    const body = await readBody(req);

    if (req.method === "POST" && req.url === "/speech-to-text") {
      if (req.headers["api-subscription-key"] !== MOCK_KEY) {
        log("STT 403 bad key");
        sendError(res, 403, "invalid_api_key_error", "Invalid API key");
        return;
      }
      // Parse the multipart body with the built-in Request/FormData.
      const form = await new Request("http://x", {
        method: "POST",
        headers: { "content-type": String(req.headers["content-type"]) },
        body: new Uint8Array(body), // copy: TS (and fetch) want plain bytes, not a Buffer
      })
        .formData()
        .catch(() => null);
      const file = form?.get("file");
      if (!form || !(file instanceof Blob)) {
        log("STT 400 no file");
        sendError(res, 400, "invalid_request_error", "file is required");
        return;
      }
      let seconds: number;
      try {
        const wav = decodeWav(Buffer.from(await file.arrayBuffer()));
        if (wav.sampleRate !== 16000) {
          throw new Error(`expected 16000 Hz, got ${wav.sampleRate}`);
        }
        seconds = wav.samples.length / wav.sampleRate;
      } catch (err) {
        log(`STT 400 ${(err as Error).message}`);
        sendError(res, 400, "invalid_request_error", (err as Error).message);
        return;
      }
      const transcript = MOCK_TRANSCRIPTS[sttCount % MOCK_TRANSCRIPTS.length];
      sttCount += 1;
      log(
        `STT ${seconds.toFixed(2)} s model=${form.get("model")} → "${transcript}"`,
      );
      sendJson(res, 200, {
        request_id: `mock-${sttCount}`,
        transcript: transcript,
        language_code: "en-IN",
      });
      return;
    }

    if (req.method === "POST" && req.url === "/text-to-speech") {
      if (req.headers["api-subscription-key"] !== MOCK_KEY) {
        log("TTS 403 bad key");
        sendError(res, 403, "invalid_api_key_error", "Invalid API key");
        return;
      }
      const j = JSON.parse(body.toString()) as Json;
      const text = String(j.text ?? "");
      const rate = Number(j.speech_sample_rate ?? 22050); // real API default
      if (text === "" || text.length > 2500 || !j.language_code) {
        log("TTS 400 bad text or language_code");
        sendError(res, 400, "invalid_request_error", "bad text/language_code");
        return;
      }
      if (!TTS_RATES.includes(rate)) {
        log(`TTS 400 rate ${rate}`);
        sendError(res, 400, "invalid_request_error", `bad rate ${rate}`);
        return;
      }
      log(`TTS ${j.language_code} ${j.speaker} ${rate} Hz "${text}"`);
      const wav = encodeWav(tone(text, rate), rate);
      sendJson(res, 200, {
        request_id: "mock",
        audios: [wav.toString("base64")],
      });
      return;
    }

    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      if (req.headers.authorization !== `Bearer ${MOCK_KEY}`) {
        log("LLM 401 bad key");
        sendError(res, 401, "invalid_api_key_error", "Invalid API key");
        return;
      }
      const j = JSON.parse(body.toString()) as {
        messages: Json[];
        tools?: unknown[];
      };
      const message = mockLlmReply(j.messages);
      log(
        `LLM ${j.messages.length} messages, ${j.tools?.length ?? 0} tools → ` +
          (message.tool_calls ? "tool call" : `"${message.content}"`),
      );
      sendJson(res, 200, {
        id: "mock",
        object: "chat.completion",
        choices: [
          {
            index: 0,
            message: message,
            finish_reason: message.tool_calls ? "tool_calls" : "stop",
          },
        ],
      });
      return;
    }

    sendError(res, 404, "not_found_error", `no route ${req.method} ${req.url}`);
  });
}
