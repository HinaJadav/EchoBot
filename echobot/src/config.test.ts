import { describe, it, expect } from "vitest";
import { readConfig } from "./config.js";

// The provider settings every config needs (they have no defaults).
const PROVIDERS = {
  SARVAM_BASE_URL: "http://localhost:9999/",
  SARVAM_API_KEY: "mock-key",
  LLM_BASE_URL: "http://localhost:9999/v1",
  LLM_API_KEY: "mock-key",
  LLM_MODEL: "mock-llm",
};

describe("readConfig", () => {
  it("uses defaults when only the provider settings are set", () => {
    expect(readConfig(PROVIDERS)).toEqual({
      onVercel: false,
      port: 8080,
      endSilenceMs: 600,
      vadDebug: false,
      sarvamBaseUrl: "http://localhost:9999", // trailing "/" removed
      sarvamApiKey: "mock-key",
      llmBaseUrl: "http://localhost:9999/v1",
      llmApiKey: "mock-key",
      llmModel: "mock-llm",
      ttsSpeaker: "shubh",
      ttsPace: { "en-IN": 1, "hi-IN": 1, "gu-IN": 1 }, // Sarvam's default
      ttsStream: true, // streaming on by default
      sttStream: true,
      demoCode: null, // demo guard off locally
      maxCallSeconds: 0,
      maxTurns: 0,
      saveRecordings: true,
    });
  });

  it("on Vercel, refuses to start without a demo code", () => {
    const env = { ...PROVIDERS, VERCEL: "1" };
    expect(() => readConfig(env)).toThrow("DEMO_CODE is empty");
    const config = readConfig({ ...env, DEMO_CODE: "clinic42" });
    expect(config.onVercel).toBe(true);
    expect(config.demoCode).toBe("clinic42");
  });

  it("reads the demo guard settings (step 19)", () => {
    const config = readConfig({
      ...PROVIDERS,
      DEMO_CODE: " clinic42 ",
      MAX_CALL_SECONDS: "180",
      MAX_TURNS: "20",
      SAVE_RECORDINGS: "0",
    });
    expect(config.demoCode).toBe("clinic42"); // spaces trimmed
    expect(config.maxCallSeconds).toBe(180);
    expect(config.maxTurns).toBe(20);
    expect(config.saveRecordings).toBe(false);
    expect(() => readConfig({ ...PROVIDERS, MAX_TURNS: "-1" })).toThrow(
      "MAX_TURNS",
    );
  });

  it("a public deploy (REQUIRE_DEMO_CODE=1) refuses to start without a code", () => {
    expect(() =>
      readConfig({ ...PROVIDERS, REQUIRE_DEMO_CODE: "1", DEMO_CODE: " " }),
    ).toThrow("DEMO_CODE is empty");
    const ok = readConfig({
      ...PROVIDERS,
      REQUIRE_DEMO_CODE: "1",
      DEMO_CODE: "clinic42",
    });
    expect(ok.demoCode).toBe("clinic42");
  });

  it("reads numbers and the debug flag", () => {
    const config = readConfig({
      ...PROVIDERS,
      PORT: "3000",
      END_SILENCE_MS: "800",
      VAD_DEBUG: "1",
      TTS_SPEAKER: "ritu",
      TTS_STREAM: "0",
      STT_STREAM: "0",
    });
    expect(config.port).toBe(3000);
    expect(config.endSilenceMs).toBe(800);
    expect(config.vadDebug).toBe(true);
    expect(config.ttsSpeaker).toBe("ritu");
    expect(config.ttsStream).toBe(false);
    expect(config.sttStream).toBe(false);
  });

  it("reads a TTS pace per language", () => {
    const config = readConfig({ ...PROVIDERS, TTS_PACE_GU: "1.2" });
    expect(config.ttsPace).toEqual({ "en-IN": 1, "hi-IN": 1, "gu-IN": 1.2 });
  });

  it("throws on a TTS pace outside 0.5-2.0 or not a number", () => {
    expect(() => readConfig({ ...PROVIDERS, TTS_PACE_GU: "2.5" })).toThrow(
      'TTS_PACE_GU must be a number 0.5-2, got "2.5"',
    );
    expect(() => readConfig({ ...PROVIDERS, TTS_PACE_HI: "fast" })).toThrow(
      "TTS_PACE_HI",
    );
    expect(() => readConfig({ ...PROVIDERS, TTS_PACE_EN: "" })).toThrow(
      "TTS_PACE_EN",
    );
  });

  it("throws on a PORT that is not a valid port", () => {
    expect(() => readConfig({ ...PROVIDERS, PORT: "abc" })).toThrow(
      'got "abc"',
    );
    expect(() => readConfig({ ...PROVIDERS, PORT: "" })).toThrow();
    expect(() => readConfig({ ...PROVIDERS, PORT: "80.5" })).toThrow();
    expect(() => readConfig({ ...PROVIDERS, PORT: "70000" })).toThrow();
  });

  it("throws on an END_SILENCE_MS outside 100-5000", () => {
    expect(() => readConfig({ ...PROVIDERS, END_SILENCE_MS: "50" })).toThrow(
      "END_SILENCE_MS",
    );
    expect(() => readConfig({ ...PROVIDERS, END_SILENCE_MS: "6000" })).toThrow(
      "END_SILENCE_MS",
    );
  });

  it("names the missing key instead of failing later inside fetch", () => {
    const noKey = { ...PROVIDERS, SARVAM_API_KEY: undefined };
    expect(() => readConfig(noKey)).toThrow("Missing SARVAM_API_KEY");
    const blank = { ...PROVIDERS, LLM_MODEL: "  " };
    expect(() => readConfig(blank)).toThrow("Missing LLM_MODEL");
  });
});
