import { describe, it, expect } from "vitest";
import { readConfig } from "./config.js";

describe("readConfig", () => {
  it("uses defaults when nothing is set", () => {
    expect(readConfig({})).toEqual({
      port: 8080,
      endSilenceMs: 600,
      vadDebug: false,
    });
  });

  it("reads numbers and the debug flag", () => {
    const config = readConfig({
      PORT: "3000",
      END_SILENCE_MS: "800",
      VAD_DEBUG: "1",
    });
    expect(config).toEqual({ port: 3000, endSilenceMs: 800, vadDebug: true });
  });

  it("throws on a PORT that is not a valid port", () => {
    expect(() => readConfig({ PORT: "abc" })).toThrow('got "abc"');
    expect(() => readConfig({ PORT: "" })).toThrow();
    expect(() => readConfig({ PORT: "80.5" })).toThrow();
    expect(() => readConfig({ PORT: "70000" })).toThrow();
  });

  it("throws on an END_SILENCE_MS outside 100-5000", () => {
    expect(() => readConfig({ END_SILENCE_MS: "50" })).toThrow(
      "END_SILENCE_MS",
    );
    expect(() => readConfig({ END_SILENCE_MS: "6000" })).toThrow(
      "END_SILENCE_MS",
    );
  });
});
