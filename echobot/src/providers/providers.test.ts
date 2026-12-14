import type { AddressInfo } from "node:net";
import type http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { concatPcm } from "../audio/pcm.js";
import { encodeWav } from "../audio/wav.js";
import { createMockServer, MOCK_KEY } from "../mock/mock-server.js";
import { checkOk, errorText } from "./http.js";
import { OpenAiCompatibleLlm } from "./openai-llm.js";
import { parseSttResponse, SarvamStt } from "./sarvam-stt.js";
import { parseSttEvent, SarvamSttStream } from "./sarvam-stt-stream.js";
import { parseTtsResponse, SarvamTts } from "./sarvam-tts.js";
import { parseTtsEvent, SarvamTtsStream } from "./sarvam-tts-stream.js";

const oneSecond = new Int16Array(16000);
// Sarvam's default speed in every language.
const PACE = { "en-IN": 1, "hi-IN": 1, "gu-IN": 1 };

describe("parsers (no HTTP)", () => {
  it("STT: reads transcript and keeps only our languages", () => {
    expect(
      parseSttResponse({ transcript: " hi ", language_code: "gu-IN" }),
    ).toEqual({ text: "hi", lang: "gu-IN" });
    expect(
      parseSttResponse({ transcript: "x", language_code: "ta-IN" }).lang,
    ).toBe(null);
    expect(() => parseSttResponse({})).toThrow("no transcript");
  });

  it("TTS: joins base64 WAVs and rejects a wrong sample rate", () => {
    const a = encodeWav(Int16Array.from([1, 2]), 16000).toString("base64");
    const b = encodeWav(Int16Array.from([3]), 16000).toString("base64");
    expect(Array.from(parseTtsResponse({ audios: [a, b] }))).toEqual([1, 2, 3]);
    const slow = encodeWav(Int16Array.from([1]), 22050).toString("base64");
    expect(() => parseTtsResponse({ audios: [slow] })).toThrow("22050 Hz");
    expect(() => parseTtsResponse({ audios: [] })).toThrow("no audios");
  });

  it("TTS stream events: audio, final, error, and mp3 rejected", () => {
    const audio = parseTtsEvent(
      JSON.stringify({
        type: "audio",
        data: { content_type: "audio/pcm", audio: "AQA=" },
      }),
    );
    expect(audio).toEqual({ kind: "audio", bytes: Buffer.from([1, 0]) });
    expect(
      parseTtsEvent('{"type":"event","data":{"event_type":"final"}}'),
    ).toEqual({ kind: "final" });
    expect(
      parseTtsEvent('{"type":"error","data":{"message":"bad speaker"}}'),
    ).toEqual({ kind: "error", message: "bad speaker" });
    expect(() =>
      parseTtsEvent(
        '{"type":"audio","data":{"content_type":"audio/mpeg","audio":""}}',
      ),
    ).toThrow("expected audio/pcm");
  });

  it("STT stream events: final with language, fatal vs non-fatal errors", () => {
    expect(
      parseSttEvent(
        '{"event":"transcript.final","utterance_idx":0,"text":" hi ","language":"gu-IN"}',
      ),
    ).toEqual({ kind: "final", transcript: { text: "hi", lang: "gu-IN" } });
    expect(
      parseSttEvent(
        '{"event":"error","code":"invalid_request","is_fatal":true,"message":"no language_code"}',
      ),
    ).toEqual({ kind: "error", message: "invalid_request: no language_code" });
    // chunk_too_large is not fatal: the session goes on.
    expect(
      parseSttEvent(
        '{"event":"error","code":"chunk_too_large","is_fatal":false,"message":"x"}',
      ),
    ).toEqual({ kind: "other" });
    expect(parseSttEvent('{"event":"transcript.partial","text":"h"}')).toEqual({
      kind: "other",
    });
  });

  it("checkOk: shows the provider's error message", async () => {
    const res = new Response(
      JSON.stringify({ error: { message: "Invalid API key" } }),
      { status: 403 },
    );
    await expect(checkOk(res, "STT")).rejects.toThrow(
      "STT failed: HTTP 403 Invalid API key",
    );
  });
});

describe("adapters against the mock server", () => {
  let server: http.Server;
  let base = "";

  beforeAll(async () => {
    server = createMockServer(() => {});
    // Port 0 = the OS picks a free port, so tests never clash with a running mock.
    await new Promise<void>((done) => server.listen(0, done));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
  });

  it("STT sends a 16 kHz WAV and gets a transcript", async () => {
    const stt = new SarvamStt(base, MOCK_KEY);
    const result = await stt.transcribe(oneSecond);
    expect(result).toEqual({ text: "Hello, my name is Hina.", lang: "en-IN" });
  });

  it("STT with a wrong key fails with a readable error", async () => {
    const stt = new SarvamStt(base, "wrong");
    await expect(stt.transcribe(oneSecond)).rejects.toThrow(
      "STT failed: HTTP 403 Invalid API key",
    );
  });

  it("TTS returns 16 kHz PCM", async () => {
    const tts = new SarvamTts(base, MOCK_KEY, "shubh", PACE);
    const pcm = await tts.synthesize("Hello", "en-IN"); // 5 chars × 60 ms
    expect(pcm.length).toBe(0.3 * 16000);
  });

  it("STT stream: chunks while speaking, final transcript after finish()", async () => {
    const stream = new SarvamSttStream(base, MOCK_KEY).open();
    // Sent right away, before the socket is even open: must be queued, not lost.
    for (let i = 0; i < 10; i++) {
      stream.send(new Int16Array(1600)); // 100 ms each
    }
    const heard = await stream.finish();
    expect(heard.lang).toBe("en-IN");
    expect(heard.text.length).toBeGreaterThan(0);
  });

  it("STT stream with a wrong key rejects (so the session can use REST)", async () => {
    const stream = new SarvamSttStream(base, "wrong").open();
    stream.send(new Int16Array(1600));
    await expect(stream.finish()).rejects.toThrow(
      "Unexpected server response: 403",
    );
  });

  it("TTS sends the caller's language pace: Gujarati 2.0 = half as long", async () => {
    const pace = { "en-IN": 1, "hi-IN": 1, "gu-IN": 2 };
    const tts = new SarvamTts(base, MOCK_KEY, "shubh", pace);
    const en = await tts.synthesize("Hello", "en-IN");
    const gu = await tts.synthesize("Hello", "gu-IN");
    expect(en.length).toBe(0.3 * 16000);
    expect(gu.length).toBe(0.15 * 16000);
    const chunks: Int16Array[] = [];
    const stream = new SarvamTtsStream(base, MOCK_KEY, "shubh", pace);
    await stream.stream("Hello", "gu-IN", (pcm) => chunks.push(pcm));
    expect(concatPcm(chunks).length).toBe(0.15 * 16000);
  });

  it("TTS with a pace outside 0.5-2.0 fails with a readable error", async () => {
    const pace = { "en-IN": 3, "hi-IN": 1, "gu-IN": 1 };
    const tts = new SarvamTts(base, MOCK_KEY, "shubh", pace);
    await expect(tts.synthesize("Hello", "en-IN")).rejects.toThrow(
      "TTS failed: HTTP 400 bad pace 3",
    );
  });

  it("TTS stream gives 16 kHz PCM in chunks, same audio as REST", async () => {
    const stream = new SarvamTtsStream(base, MOCK_KEY, "shubh", PACE);
    const chunks: Int16Array[] = [];
    await stream.stream("Hello", "en-IN", (pcm) => chunks.push(pcm));
    const rest = await new SarvamTts(base, MOCK_KEY, "shubh", PACE).synthesize(
      "Hello",
      "en-IN",
    );
    expect(chunks.length).toBe(3); // 9600 bytes in 3201-byte pieces
    expect(Array.from(concatPcm(chunks))).toEqual(Array.from(rest));
  });

  it("TTS stream with a wrong key fails on the handshake", async () => {
    const stream = new SarvamTtsStream(base, "wrong", "shubh", PACE);
    await expect(stream.stream("Hello", "en-IN", () => {})).rejects.toThrow(
      "Unexpected server response: 403",
    );
  });

  it("LLM streams text piece by piece, then returns the whole reply", async () => {
    const llm = new OpenAiCompatibleLlm(`${base}/v1`, MOCK_KEY, "mock-llm");
    const pieces: string[] = [];
    const reply = await llm.chat([{ role: "user", content: "hi" }], [], (p) =>
      pieces.push(p),
    );
    const whole = "You said: hi. How can I help you today?";
    expect(reply).toEqual({ text: whole, toolCalls: [] });
    expect(pieces.length).toBe(9); // one per word
    expect(pieces.join("")).toBe(whole);
  });

  it("LLM streams a tool call whose arguments arrive in pieces", async () => {
    const llm = new OpenAiCompatibleLlm(`${base}/v1`, MOCK_KEY, "mock-llm");
    const reply = await llm.chat(
      [{ role: "user", content: "what time do you open?" }],
      [],
      () => {},
    );
    expect(reply.text).toBe("");
    expect(reply.toolCalls).toEqual([
      {
        id: "call_1",
        type: "function",
        function: { name: "getClinicInfo", arguments: '{"topic":"hours"}' },
      },
    ]);
  });

  it("barge-in stops the LLM stream mid-reply: rejects, no more pieces", async () => {
    const llm = new OpenAiCompatibleLlm(`${base}/v1`, MOCK_KEY, "mock-llm");
    const controller = new AbortController();
    const pieces: string[] = [];
    const reply = llm.chat(
      [{ role: "user", content: "hi" }],
      [],
      (p) => {
        pieces.push(p);
        if (pieces.length === 2) {
          controller.abort(); // the caller talks after 2 words
        }
      },
      controller.signal,
    );
    await expect(reply).rejects.toThrow(/abort/i);
    expect(pieces.length).toBe(2); // not the 9 a full reply has
  });

  it("barge-in stops the TTS stream: rejects, no audio after the abort", async () => {
    const stream = new SarvamTtsStream(base, MOCK_KEY, "shubh", PACE);
    const controller = new AbortController();
    let chunks = 0;
    // "Hello" × 10 = 3 s of audio = 30 chunks if it ran to the end.
    const done = stream.stream(
      "Hello ".repeat(10),
      "en-IN",
      () => {
        chunks += 1;
        controller.abort();
      },
      controller.signal,
    );
    await expect(done).rejects.toThrow("TTS stream stopped (barge-in)");
    await new Promise((wait) => setTimeout(wait, 100)); // mock would still be sending
    expect(chunks).toBe(1);
  });

  it("LLM with a wrong key fails before streaming", async () => {
    const llm = new OpenAiCompatibleLlm(`${base}/v1`, "wrong", "mock-llm");
    await expect(
      llm.chat([{ role: "user", content: "hi" }], [], () => {}),
    ).rejects.toThrow("LLM failed: HTTP 401 Invalid API key");
  });
});

describe("errorText", () => {
  it("adds the network reason that fetch hides in err.cause", async () => {
    // Open a server on a free port, close it: now nothing listens there.
    const closed = createMockServer(() => {});
    await new Promise<void>((done) => closed.listen(0, done));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((done) => closed.close(done));
    const err = await fetch(`http://localhost:${port}`).catch(
      (e: unknown) => e,
    );
    expect(errorText(err)).toBe("fetch failed (ECONNREFUSED)");
    expect(errorText(new Error("plain"))).toBe("plain");
  });
});

describe("STT stream fallback switch in the mock", () => {
  it("--break-stt-stream makes the stream fail with a fatal error", async () => {
    const broken = createMockServer(() => {}, { breakSttStream: true });
    await new Promise<void>((done) => broken.listen(0, done));
    const port = (broken.address() as AddressInfo).port;
    const stream = new SarvamSttStream(
      `http://localhost:${port}`,
      MOCK_KEY,
    ).open();
    stream.send(new Int16Array(1600));
    await expect(stream.finish()).rejects.toThrow(
      "STT stream failed: internal_error: mock: stream broken on purpose",
    );
    broken.close();
  });
});
