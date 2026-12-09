import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { WebSocketServer } from "ws";
import { loadConfig } from "./config.js";
import { parseMessage } from "./protocol/messages.js";

const config = loadConfig();
// ESM has no __dirname; import.meta.dirname is this file's folder (Node 20.11+).
const PAGE_PATH = path.join(import.meta.dirname, "..", "public", "index.html");

// 1. HTTP server: hands the browser the page, once.
const server = http.createServer((req, res) => {
  if (req.url !== "/") {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  fs.readFile(PAGE_PATH, (err, page) => {
    if (err) {
      res.writeHead(500);
      res.end("could not read index.html");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(page);
  });
});

// 2. WebSocket server on the same port: one open socket = one call.
const wss = new WebSocketServer({ server });
let nextCallId = 1;

wss.on("connection", (socket) => {
  const callId = nextCallId;
  nextCallId = nextCallId + 1;
  console.log(`[call ${callId}] connected`);

  socket.on("message", (data) => {
    const text = data.toString();
    const msg = parseMessage(text);
    if (msg === null) {
      console.log(`[call ${callId}] bad message, ignored: ${text}`);
      return;
    }
    console.log(`[call ${callId}] got`, msg);
  });

  socket.on("close", () => {
    console.log(`[call ${callId}] closed`);
  });

  socket.send(JSON.stringify({ type: "hello", callId: callId }));
});

server.listen(config.port, () => {
  console.log(`open http://localhost:${config.port}`);
});
