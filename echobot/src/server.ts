import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { loadConfig } from "./config.js";
import {
  CLOSE_CODES,
  codeAllowed,
  LIMIT_TEXT,
  pathFromUrl,
  type LimitReason,
} from "./demo/guard.js";
import { CallSession } from "./session/call-session.js";
import { OpenAiCompatibleLlm } from "./providers/openai-llm.js";
import { SarvamStt } from "./providers/sarvam-stt.js";
import { SarvamSttStream } from "./providers/sarvam-stt-stream.js";
import { SarvamTts } from "./providers/sarvam-tts.js";
import { SarvamTtsStream } from "./providers/sarvam-tts-stream.js";
import { loadSileroModel } from "./vad/silero.js";
import { DEFAULT_TURN_OPTIONS, type TurnOptions } from "./vad/turn-detector.js";

const config = loadConfig();
const turnOptions: TurnOptions = {
  ...DEFAULT_TURN_OPTIONS,
  endSilenceMs: config.endSilenceMs,
};
// Load the VAD model once, before accepting calls. If it fails, the server must not start.
const vadModel = await loadSileroModel(
  path.join(import.meta.dirname, "..", "models", "silero_vad.onnx"),
);
console.log(`VAD model loaded, END_SILENCE_MS=${config.endSilenceMs}`);
// Provider adapters: created once, shared by all calls (they hold settings, no call data).
const stt = new SarvamStt(config.sarvamBaseUrl, config.sarvamApiKey);
const llm = new OpenAiCompatibleLlm(
  config.llmBaseUrl,
  config.llmApiKey,
  config.llmModel,
);
const tts = new SarvamTts(
  config.sarvamBaseUrl,
  config.sarvamApiKey,
  config.ttsSpeaker,
  config.ttsPace,
);
// Streaming STT/TTS, if on. The REST adapters stay: they are the fallback when a stream fails.
let sttStream: SarvamSttStream | null = null;
if (config.sttStream) {
  sttStream = new SarvamSttStream(config.sarvamBaseUrl, config.sarvamApiKey);
}
let ttsStream: SarvamTtsStream | null = null;
if (config.ttsStream) {
  ttsStream = new SarvamTtsStream(
    config.sarvamBaseUrl,
    config.sarvamApiKey,
    config.ttsSpeaker,
    config.ttsPace,
  );
}
console.log(
  `demo guard: code ${config.demoCode === null ? "off" : "on"}, MAX_CALL_SECONDS=${config.maxCallSeconds}, MAX_TURNS=${config.maxTurns}, SAVE_RECORDINGS=${config.saveRecordings ? 1 : 0}`,
);
console.log(
  `providers: STT + TTS ${config.sarvamBaseUrl}, LLM ${config.llmBaseUrl} (${config.llmModel}), STT_STREAM=${config.sttStream ? 1 : 0}, TTS_STREAM=${config.ttsStream ? 1 : 0}, TTS_PACE en/hi/gu=${config.ttsPace["en-IN"]}/${config.ttsPace["hi-IN"]}/${config.ttsPace["gu-IN"]}`,
);
// ESM has no __dirname; import.meta.dirname is this file's folder (Node 20.11+).
const PUBLIC_DIR = path.join(import.meta.dirname, "..", "public");

// Only these URLs are served. A fixed list means a URL like "/../.env" can never reach other files.
// JS must be sent as text/javascript, or the browser refuses to load it as a module.
const PUBLIC_FILES = new Map([
  ["/", { file: "index.html", type: "text/html; charset=utf-8" }],
  [
    "/mic-processor.js",
    { file: "mic-processor.js", type: "text/javascript; charset=utf-8" },
  ],
  [
    "/pcm-convert.js",
    { file: "pcm-convert.js", type: "text/javascript; charset=utf-8" },
  ],
  [
    "/player-processor.js",
    { file: "player-processor.js", type: "text/javascript; charset=utf-8" },
  ],
  [
    "/pcm-play.js",
    { file: "pcm-play.js", type: "text/javascript; charset=utf-8" },
  ],
]);

// 1. HTTP server: hands the browser the page and its scripts.
const server = http.createServer((req, res) => {
  const entry = PUBLIC_FILES.get(pathFromUrl(req.url));
  if (entry === undefined) {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  fs.readFile(path.join(PUBLIC_DIR, entry.file), (err, content) => {
    if (err) {
      res.writeHead(500);
      res.end(`could not read ${entry.file}`);
      return;
    }
    res.writeHead(200, { "Content-Type": entry.type });
    res.end(content);
  });
});

// 2. WebSocket server on the same port: one open socket = one call.
const wss = new WebSocketServer({ server });
let nextCallId = 1;

// Tells the page why (it shows the text), then closes with our own code.
function endCall(socket: WebSocket, reason: LimitReason): void {
  if (socket.readyState !== WebSocket.OPEN) {
    return;
  }
  socket.send(
    JSON.stringify({ type: "limit", reason: reason, text: LIMIT_TEXT[reason] }),
  );
  socket.close(CLOSE_CODES[reason], reason);
}

wss.on("connection", (socket, req) => {
  // Checked before any call state exists: a wrong code costs nothing.
  if (!codeAllowed(config.demoCode, req.url)) {
    console.log("refused a call: wrong or missing demo code");
    endCall(socket, "code");
    return;
  }
  const callId = nextCallId;
  nextCallId = nextCallId + 1;
  const session = new CallSession(callId, {
    vadModel,
    turnOptions,
    vadDebug: config.vadDebug,
    stt: stt,
    sttStream: sttStream,
    llm: llm,
    tts: tts,
    ttsStream: ttsStream,
    maxTurns: config.maxTurns,
    saveRecordings: config.saveRecordings,
    endCall: (reason) => endCall(socket, reason),
    sendAudio: (pcm) => {
      if (socket.readyState === WebSocket.OPEN) {
        // Send exactly this array's bytes (a view may sit inside a bigger buffer).
        socket.send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
      }
    },
    send: (msg) => {
      // The socket can close while VAD is still working on queued frames.
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(msg));
      }
    },
  });

  // Binary message = one audio frame. Text message = JSON control message.
  socket.on("message", (data, isBinary) => {
    if (isBinary) {
      session.onAudio(data as Buffer);
    } else {
      session.onText(data.toString());
    }
  });

  // Time limit: one timer per call, cleared when the call ends first.
  let timeLimit: NodeJS.Timeout | null = null;
  if (config.maxCallSeconds > 0) {
    timeLimit = setTimeout(
      () => endCall(socket, "time"),
      config.maxCallSeconds * 1000,
    );
  }

  socket.on("close", () => {
    if (timeLimit !== null) {
      clearTimeout(timeLimit);
    }
    session.onClose();
  });

  socket.send(JSON.stringify({ type: "hello", callId: callId }));
});

// Busy port → one clear line instead of a 20-line stack trace. Needed on both objects:
// wss re-emits the http server's errors, and an unhandled "error" event crashes Node.
function onListenError(err: NodeJS.ErrnoException): void {
  if (err.code === "EADDRINUSE") {
    console.error(
      `port ${config.port} is busy: is another "npm start" still running? Stop it (Ctrl+C) or set PORT in .env.`,
    );
    process.exit(1);
  }
  throw err;
}
server.on("error", onListenError);
wss.on("error", onListenError);

// On Vercel the platform opens the port itself and uses the exported server (api/server.ts).
if (!config.onVercel) {
  server.listen(config.port, () => {
    console.log(`open http://localhost:${config.port}`);
  });
}

export default server;
