// Fake Sarvam STT/TTS + OpenAI-compatible LLM. Lets us build and test every step
// with no real key and no cost. It checks requests the way the real APIs do
// (key, multipart file, sample rate) and fails with the same error shape.
import http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { decodeWav, encodeWav } from "../audio/wav.js";

export const MOCK_KEY = "mock-key";

// STT answers in this order, then repeats. Turn 3 only works if turn 1 is in the history.
export const MOCK_TRANSCRIPTS = [
  "Hello, my name is Hina.",
  "What time do you open?",
  "What is my name?",
];

const TTS_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000];

// Streaming LLM: delay between words. Real models take ~20-60 ms per token.
const MOCK_WORD_MS = 40;

// TTS makes audio 5× faster than real time: 1 s of speech takes 200 ms. REST waits
// for all of it; the stream sends each chunk as soon as it is made. That difference
// is what step 12 measures.
const MOCK_TTS_SPEED = 5;
const TTS_STREAM_RATES = [8000, 16000, 22050, 24000]; // WebSocket allows fewer than REST
const TTS_CHUNK_BYTES = 3201; // ~100 ms; odd on purpose: clients must carry the odd byte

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
// pace = speaking speed (Sarvam: 0.5-2.0, default 1): pace 2 = half as long.
function tone(text: string, rate: number, pace: number): Int16Array {
  const seconds = Math.min(0.06 * text.length, 5) / pace;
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
  // Two sentences, so the bot can start speaking sentence 1 while 2 is still streaming.
  const said = text.replace(/[.!?]+$/, "");
  return {
    role: "assistant",
    content: `You said: ${said}. How can I help you today?`,
  };
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

// The same reply as server-sent events, cut the way real APIs cut it: text word by
// word, tool-call arguments in pieces, a usage-only chunk with "choices": [], then [DONE].
// Each event is written in two halves, so the client must glue half lines back together.
async function streamReply(res: http.ServerResponse, message: Json) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = async (chunk: unknown) => {
    const event = `data: ${JSON.stringify(chunk)}\n\n`;
    const half = Math.floor(event.length / 2);
    res.write(event.slice(0, half));
    await wait(1);
    res.write(event.slice(half));
  };
  const delta = (d: Json, finish: string | null = null) => ({
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: d, finish_reason: finish }],
  });
  const calls = message.tool_calls as
    { id: string; function: { name: string; arguments: string } }[] | undefined;
  if (calls) {
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      const args = call.function.arguments;
      const half = Math.floor(args.length / 2);
      const first = {
        index: i,
        id: call.id,
        type: "function",
        function: { name: call.function.name, arguments: "" },
      };
      await send(delta({ role: "assistant", tool_calls: [first] }));
      for (const part of [args.slice(0, half), args.slice(half)]) {
        await send(
          delta({ tool_calls: [{ index: i, function: { arguments: part } }] }),
        );
      }
    }
    await send(delta({}, "tool_calls"));
  } else {
    const words = String(message.content).match(/\S+\s*/g) ?? [];
    for (const word of words) {
      await wait(MOCK_WORD_MS);
      await send(delta({ content: word }));
    }
    await send(delta({}, "stop"));
  }
  await send({
    object: "chat.completion.chunk",
    choices: [],
    usage: { total_tokens: 1 },
  });
  res.end("data: [DONE]\n\n");
}

export type MockOptions = {
  breakSttStream?: boolean; // STT WebSocket dies after the first audio: tests the REST fallback
};

export function createMockServer(
  log: (line: string) => void,
  options: MockOptions = {},
): http.Server {
  // Shared by REST and stream STT, so the transcripts go on in order either way.
  const stt = { count: 0 };
  const nextTranscript = () => {
    const text = MOCK_TRANSCRIPTS[stt.count % MOCK_TRANSCRIPTS.length];
    stt.count += 1;
    return text;
  };
  const server = http.createServer(async (req, res) => {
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
      const transcript = nextTranscript();
      log(
        `STT ${seconds.toFixed(2)} s model=${form.get("model")} → "${transcript}"`,
      );
      sendJson(res, 200, {
        request_id: `mock-${stt.count}`,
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
      const pace = Number(j.pace ?? 1);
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
      if (!(pace >= 0.5 && pace <= 2)) {
        log(`TTS 400 pace ${j.pace}`);
        sendError(res, 400, "invalid_request_error", `bad pace ${j.pace}`);
        return;
      }
      log(
        `TTS ${j.language_code} ${j.speaker} ${rate} Hz pace ${pace} "${text}"`,
      );
      const samples = tone(text, rate, pace);
      await wait((samples.length / rate / MOCK_TTS_SPEED) * 1000);
      const wav = encodeWav(samples, rate);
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
        stream?: boolean;
      };
      const message = mockLlmReply(j.messages);
      log(
        `LLM ${j.messages.length} messages, ${j.tools?.length ?? 0} tools → ` +
          (message.tool_calls ? "tool call" : `"${message.content}"`) +
          (j.stream ? " (stream)" : ""),
      );
      if (j.stream) {
        await streamReply(res, message);
        return;
      }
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
  addStreams(server, log, options, nextTranscript);
  return server;
}

// Answers a WebSocket handshake with an HTTP error, as the real API does for a bad key.
function rejectUpgrade(socket: Duplex, status: number, text: string) {
  socket.write(`HTTP/1.1 ${status} ${text}\r\n\r\n`);
  socket.destroy();
}

// WebSocket endpoints share the HTTP port: the "upgrade" request is routed by path.
function addStreams(
  server: http.Server,
  log: (line: string) => void,
  options: MockOptions,
  nextTranscript: () => string,
) {
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (req.headers["api-subscription-key"] !== MOCK_KEY) {
      log(`WS 403 bad key ${url.pathname}`);
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    if (url.pathname === "/text-to-speech/ws") {
      wss.handleUpgrade(req, socket, head, (ws) => ttsStream(ws, url, log));
      return;
    }
    if (url.pathname === "/speech-to-text-realtime/ws") {
      wss.handleUpgrade(req, socket, head, (ws) =>
        sttStream(ws, url, log, options, nextTranscript),
      );
      return;
    }
    rejectUpgrade(socket, 404, "Not Found");
  });
}

// Realtime STT WebSocket, manual endpointing: speech_start, audio_input..., speech_end
// → transcript.final. Checks the connection parameters like the real API (close 4000).
function sttStream(
  ws: WebSocket,
  url: URL,
  log: (line: string) => void,
  options: MockOptions,
  nextTranscript: () => string,
) {
  const sendJ = (msg: unknown) => ws.send(JSON.stringify(msg));
  // After a fatal error the session is over. Messages already on their way still
  // arrive during the close handshake: ignore them, like the real server.
  let dead = false;
  const fatal = (code: string, message: string, close: number) => {
    dead = true;
    log(`STT-WS ${code}: ${message}`);
    sendJ({ event: "error", code: code, is_fatal: true, message: message });
    ws.close(close, code);
  };
  const lang = url.searchParams.get("language_code");
  const rate = url.searchParams.get("sample_rate") ?? "16000";
  if (!lang) {
    fatal("invalid_request", "language_code is required", 4000);
    return;
  }
  if (rate !== "8000" && rate !== "16000") {
    fatal(
      "invalid_request",
      `sample_rate must be 8000 or 16000, got ${rate}`,
      4000,
    );
    return;
  }
  sendJ({ event: "session.begin" });
  let bytes = 0;
  let utterance = 0;
  ws.on("message", async (data) => {
    if (dead) {
      return;
    }
    const msg = JSON.parse(data.toString()) as {
      event?: string;
      audio?: string;
    };
    if (msg.event === "audio_input") {
      if (options.breakSttStream) {
        fatal("internal_error", "mock: stream broken on purpose", 1011);
        return;
      }
      bytes += Buffer.from(msg.audio ?? "", "base64").length;
    } else if (msg.event === "speech_end") {
      const seconds = bytes / 2 / Number(rate);
      await wait(150); // finalizing takes a moment, but the audio is already here
      const text = nextTranscript();
      log(`STT-WS ${seconds.toFixed(2)} s streamed → "${text}"`);
      const final: Json = {
        event: "transcript.final",
        utterance_idx: utterance,
        text: text,
      };
      if (lang === "auto") {
        final.language = "en-IN"; // only sent with language_code=auto
      }
      sendJ(final);
      utterance += 1;
      bytes = 0;
    } else if (msg.event === "end") {
      sendJ({ event: "session.end" });
      ws.close(1000);
    }
  });
}

// TTS WebSocket: config → text → flush, then audio chunks and event "final".
function ttsStream(ws: WebSocket, url: URL, log: (line: string) => void) {
  const sendJ = (msg: unknown) => ws.send(JSON.stringify(msg));
  const fail = (code: number, message: string) => {
    log(`TTS-WS ${code} ${message}`);
    sendJ({ type: "error", data: { message: message, code: code } });
  };
  let config: Json | null = null;
  let buffered = "";
  ws.on("message", async (data) => {
    let msg: { type?: string; data?: Json };
    try {
      msg = JSON.parse(data.toString());
    } catch {
      fail(500, "message is not valid JSON");
      return;
    }
    if (msg.type === "config") {
      const c = msg.data ?? {};
      const rate = Number(c.speech_sample_rate ?? 22050);
      const pace = Number(c.pace ?? 1);
      if (!c.language_code || !c.speaker) {
        fail(422, "language_code and speaker are required");
      } else if (!TTS_STREAM_RATES.includes(rate)) {
        fail(400, `bad speech_sample_rate ${rate}`);
      } else if (!(pace >= 0.5 && pace <= 2)) {
        fail(422, `bad pace ${c.pace}`);
      } else if (c.output_audio_codec !== "linear16") {
        fail(422, "mock supports output_audio_codec linear16 only");
      } else {
        config = c;
      }
    } else if (msg.type === "text") {
      buffered += String(msg.data?.text ?? "");
    } else if (msg.type === "flush") {
      if (config === null) {
        fail(422, "send config first");
        return;
      }
      const rate = Number(config.speech_sample_rate);
      const pace = Number(config.pace ?? 1);
      const text = buffered;
      buffered = "";
      log(
        `TTS-WS ${url.searchParams.get("model")} ${config.language_code} ${config.speaker} ${rate} Hz pace ${pace} "${text}"`,
      );
      const pcm = Buffer.from(tone(text, rate, pace).buffer);
      for (let i = 0; i < pcm.length; i += TTS_CHUNK_BYTES) {
        const chunk = pcm.subarray(i, i + TTS_CHUNK_BYTES);
        // Each chunk takes its share of generation time, then goes out at once.
        await wait((chunk.length / 2 / rate / MOCK_TTS_SPEED) * 1000);
        if (ws.readyState !== WebSocket.OPEN) {
          return; // client closed (e.g. barge-in): stop generating
        }
        sendJ({
          type: "audio",
          data: {
            request_id: "mock",
            content_type: "audio/pcm",
            audio: chunk.toString("base64"),
          },
        });
      }
      if (url.searchParams.get("send_completion_event") === "true") {
        sendJ({ type: "event", data: { event_type: "final" } });
      }
    }
  });
}
