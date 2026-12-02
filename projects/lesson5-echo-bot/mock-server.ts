// mock-server.ts: fake Sarvam (REST + streaming) and LLM, for testing without keys.
// Answers are fixed and "speech" is a beep: it only proves the plumbing works.
import http from "http";
import { WebSocketServer } from "ws";
import { wavBytes, sine } from "./audio";

const log = (m: string) => console.log(`[mock] ${m}`);
const beep = (seconds: number) => sine(300, seconds, 16000, 0.3);

const server = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);

  if (req.url === "/speech-to-text") {                       // REST STT (fallback path)
    log(`REST STT ${body.length} bytes`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ transcript: "ક્લિનિક કેટલા વાગે ખુલે છે?", language_code: "gu-IN" }));
    return;
  }
  if (req.url === "/v1/chat/completions") {                  // streaming LLM with one tool round
    const j = JSON.parse(body.toString());
    const hasToolResult = j.messages[j.messages.length - 1].role === "tool";
    log(`LLM ${j.messages.length} messages, last role ${j.messages[j.messages.length - 1].role}`);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (o: object) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await wait(150);                                         // pretend time-to-first-token
    if (!hasToolResult) {
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "getClinicInfo", arguments: "{}" } }] } }] });
    } else {
      for (const piece of ["ક્લિનિક સવારે ", "10 વાગે ખુલે છે। ", "સાંજે 5 થી ", "8 પણ ખુલ્લું છે।"]) {
        send({ choices: [{ delta: { content: piece } }] });
        await wait(120);
      }
    }
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }
  res.writeHead(404); res.end();
});

const wss = new WebSocketServer({ server });
wss.on("connection", (ws, req) => {
  const url = new URL(req.url ?? "", "http://x");
  if (req.headers["api-subscription-key"] !== "test-key") { ws.close(1008, "bad key"); return; }

  if (url.pathname === "/speech-to-text/ws") {               // streaming STT
    let bytes = 0;
    log(`STT stream opened (${url.searchParams.get("input_audio_codec")}, ${url.searchParams.get("sample_rate")} Hz)`);
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.audio) bytes += Buffer.from(msg.audio.data, "base64").length;
      if (msg.type === "flush") {
        log(`STT flush after ${(bytes / 32000).toFixed(2)} s of audio`);
        setTimeout(() => ws.send(JSON.stringify({
          type: "data",
          data: { request_id: "x", transcript: "ક્લિનિક કેટલા વાગે ખુલે છે?", language_code: "gu-IN", metrics: { audio_duration: bytes / 32000, processing_latency: 0.1 } },
        })), 100);
      }
    });
    return;
  }

  if (url.pathname === "/text-to-speech/ws") {               // streaming TTS
    let config: any = null, buffered = "";
    log(`TTS stream opened (model ${url.searchParams.get("model")})`);
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "config") { config = msg.data; return; }
      if (msg.type === "text") { buffered += msg.data.text; return; }
      if (msg.type === "flush") {
        const text = buffered; buffered = "";
        if (!config || config.output_audio_codec !== "linear16") { ws.send(JSON.stringify({ type: "error", data: { message: "bad config" } })); return; }
        // ~1.5 s of audio per sentence, sent in 3 chunks with an odd byte split to test re-joining
        const pcm = Buffer.from(beep(1.5).buffer);
        const parts = [pcm.subarray(0, 8001), pcm.subarray(8001, 30000), pcm.subarray(30000)];
        parts.forEach((p, i) => setTimeout(() => {
          if (ws.readyState !== ws.OPEN) return;
          ws.send(JSON.stringify({ type: "audio", data: { request_id: "x", content_type: "audio/pcm", audio: p.toString("base64") } }));
          if (i === parts.length - 1) ws.send(JSON.stringify({ type: "event", data: { event_type: "final" } }));
        }, 80 + i * 60));
        log(`TTS "${text}" (${config.speaker}, ${config.language_code}, ${config.speech_sample_rate} Hz)`);
      }
    });
    ws.on("close", () => log("TTS stream closed"));
    return;
  }
  ws.close();
});

server.listen(9999, () => log("listening on 9999"));
