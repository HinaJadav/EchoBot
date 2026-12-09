import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { WebSocketServer } from "ws";
import { loadConfig } from "./config.js";
import { CallSession } from "./session/call-session.js";

const config = loadConfig();
// ESM has no __dirname; import.meta.dirname is this file's folder (Node 20.11+).
const PUBLIC_DIR = path.join(import.meta.dirname, "..", "public");

// Only these URLs are served. A fixed list means a URL like "/../.env" can never reach other files.
// JS must be sent as text/javascript, or the browser refuses to load it as a module.
const PUBLIC_FILES = new Map([
  ["/", { file: "index.html", type: "text/html" }],
  ["/mic-processor.js", { file: "mic-processor.js", type: "text/javascript" }],
  ["/pcm-convert.js", { file: "pcm-convert.js", type: "text/javascript" }],
]);

// 1. HTTP server: hands the browser the page and its scripts.
const server = http.createServer((req, res) => {
  const entry = PUBLIC_FILES.get(req.url ?? "");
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

wss.on("connection", (socket) => {
  const callId = nextCallId;
  nextCallId = nextCallId + 1;
  const session = new CallSession(callId);

  // Binary message = one audio frame. Text message = JSON control message.
  socket.on("message", (data, isBinary) => {
    if (isBinary) {
      session.onAudio(data as Buffer);
    } else {
      session.onText(data.toString());
    }
  });

  socket.on("close", () => {
    session.onClose();
  });

  socket.send(JSON.stringify({ type: "hello", callId: callId }));
});

server.listen(config.port, () => {
  console.log(`open http://localhost:${config.port}`);
});
