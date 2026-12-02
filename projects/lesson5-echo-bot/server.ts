// server.ts: serves the page and runs one CallSession per WebSocket connection
import http from "http";
import { readFileSync } from "fs";
import { join } from "path";
import { WebSocketServer } from "ws";
import { loadSileroModel } from "./vad";
import { CallSession } from "./session";

const PORT = Number(process.env.PORT ?? 8080);

const files: Record<string, string> = {
  "/": "index.html",
  "/mic-processor.js": "mic-processor.js",
  "/player-processor.js": "player-processor.js",
};
const server = http.createServer((req, res) => {
  const name = files[req.url ?? ""];
  if (!name) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": name.endsWith(".js") ? "text/javascript" : "text/html" });
  res.end(readFileSync(join(__dirname, "public", name)));
});

(async () => {
  const model = await loadSileroModel(join(__dirname, "silero_vad.onnx"));
  const wss = new WebSocketServer({ server });
  let nextId = 1;

  wss.on("connection", (ws) => {
    const session = new CallSession(ws, model, nextId++);
    ws.on("message", (data, isBinary) => {
      if (isBinary) session.onAudio(data as Buffer);
      else session.onEvent(JSON.parse(data.toString()));
    });
    ws.on("close", () => session.end());
    ws.on("error", (e) => console.error(e));
  });

  server.listen(PORT, () => console.log(`echo bot on http://localhost:${PORT}`));
})();
