import type { AddressInfo } from "node:net";
import type http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeWav } from "../audio/wav.js";
import { createMockServer, MOCK_KEY } from "../mock/mock-server.js";
import { checkOk, errorText } from "./http.js";
import { OpenAiCompatibleLlm, parseChatResponse } from "./openai-llm.js";
import { parseSttResponse, SarvamStt } from "./sarvam-stt.js";
import { parseTtsResponse, SarvamTts } from "./sarvam-tts.js";

const oneSecond = new Int16Array(16000);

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

  it("LLM: reads text, tool calls, and guards empty choices", () => {
    const reply = parseChatResponse({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: { name: "getClinicInfo", arguments: "{}" },
              },
            ],
          },
        },
      ],
    });
    expect(reply.text).toBe("");
    expect(reply.toolCalls[0].function.name).toBe("getClinicInfo");
    expect(() => parseChatResponse({ choices: [] })).toThrow("choices[0]");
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
    const tts = new SarvamTts(base, MOCK_KEY, "shubh");
    const pcm = await tts.synthesize("Hello", "en-IN"); // 5 chars × 60 ms
    expect(pcm.length).toBe(0.3 * 16000);
  });

  it("LLM returns text", async () => {
    const llm = new OpenAiCompatibleLlm(`${base}/v1`, MOCK_KEY, "mock-llm");
    const reply = await llm.chat([{ role: "user", content: "hi" }], []);
    expect(reply).toEqual({ text: "You said: hi", toolCalls: [] });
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
