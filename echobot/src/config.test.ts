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
      port: 8080,
      endSilenceMs: 600,
      vadDebug: false,
      sarvamBaseUrl: "http://localhost:9999", // trailing "/" removed
      sarvamApiKey: "mock-key",
      llmBaseUrl: "http://localhost:9999/v1",
      llmApiKey: "mock-key",
      llmModel: "mock-llm",
      ttsSpeaker: "shubh",
      ttsStream: true, // streaming on by default
      sttStream: true,
    });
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
