// server.ts (Step 0): serve the web page, and accept one WebSocket per call.
import http from "http";
import { readFileSync } from "fs";
import { join } from "path";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT ?? 8080);
const PUBLIC = join(__dirname, "..", "public"); // echobot/public

// 1. A tiny HTTP server: URL path → file in public/
const files: Record<string, string> = {
  "/": "index.html",
};
const server = http.createServer((req, res) => {
  const name = files[req.url ?? ""];
  if (!name) { res.writeHead(404); res.end("not found"); return; }
  const type = name.endsWith(".js") ? "text/javascript" : "text/html";
  res.writeHead(200, { "Content-Type": type });
  res.end(readFileSync(join(PUBLIC, name)));
});

// 2. The WebSocket server shares the same HTTP server (same port)
const wss = new WebSocketServer({ server });
let nextId = 1;

wss.on("connection", (ws) => {
  const id = nextId++;
  console.log(`[call ${id}] connected`);
  ws.send(JSON.stringify({ type: "hello", id }));   // server speaks first

  ws.on("message", (data, isBinary) => {
    console.log(`[call ${id}] got ${isBinary ? "binary" : "text"}: ${isBinary ? (data as Buffer).length + " bytes" : data.toString()}`);
  });
  ws.on("close", () => console.log(`[call ${id}] closed`));
  ws.on("error", (e) => console.error(`[call ${id}]`, e));
});

server.listen(PORT, () => console.log(`echobot on http://localhost:${PORT}`));
