// mock-server.ts: a fake Sarvam + LLM server for testing the adapters without API keys
import http from "http";
import { wavBytes, sine } from "./audio";

const log: string[] = [];
const server = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);

  if (req.url === "/speech-to-text") {
    const s = body.toString("latin1");
    const ok = req.headers["api-subscription-key"] === "test-key" && s.includes('name="model"') &&
      s.includes("saaras:v4") && s.includes("RIFF") && (req.headers["content-type"] ?? "").startsWith("multipart/form-data");
    log.push(`STT multipart ok=${ok} bytes=${body.length}`);
    res.writeHead(ok ? 200 : 400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ request_id: "x", transcript: "કાલે ક્લિનિક કેટલા વાગે ખુલે છે?", language_code: "gu-IN" }));
    return;
  }
  if (req.url === "/text-to-speech") {
    const j = JSON.parse(body.toString());
    log.push(`TTS ${j.language_code} ${j.speaker} ${j.speech_sample_rate} ${j.output_audio_codec} "${j.text}"`);
    const wav = wavBytes(sine(300, 0.02 * j.text.length, 16000), 16000);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ request_id: "x", audios: [wav.toString("base64")] }));
    return;
  }
  if (req.url === "/v1/chat/completions") {
    const j = JSON.parse(body.toString());
    const hasToolResult = j.messages.some((m: any) => m.role === "tool");
    log.push(`LLM call: ${j.messages.length} messages, tools=${j.tools?.length ?? 0}, toolResult=${hasToolResult}`);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (o: any) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const wait = () => new Promise((r) => setTimeout(r, 30));
    if (!hasToolResult) {
      // first round: ask for a tool, with the arguments split across chunks (like real APIs)
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "getClinicInfo", arguments: "" } }] } }] });
      await wait();
      send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "{" } }] } }] });
      send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "}" } }] }, finish_reason: "tool_calls" }] });
    } else {
      const reply = ["ક્લિનિક સવારે ", "10 વાગે ખુલે છે। ", "સાંજે 5 થી ", "8 પણ ખુલ્લું છે।"];
      for (const piece of reply) { send({ choices: [{ delta: { content: piece } }] }); await wait(); }
    }
    send({ choices: [], usage: { total_tokens: 10 } });   // final usage chunk with no choices
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }
  res.writeHead(404); res.end();
});
server.listen(9999, () => console.log("mock on 9999"));
process.on("SIGTERM", () => { console.log(log.join("\n")); process.exit(0); });
