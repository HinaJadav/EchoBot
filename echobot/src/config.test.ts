import { describe, it, expect } from "vitest";
import { readConfig } from "./config.js";

describe("readConfig", () => {
  it("uses port 8080 when PORT is not set", () => {
    expect(readConfig({})).toEqual({ port: 8080 });
  });

  it("reads PORT as a number", () => {
    expect(readConfig({ PORT: "3000" })).toEqual({ port: 3000 });
  });

  it("throws on a PORT that is not a valid port", () => {
    expect(() => readConfig({ PORT: "abc" })).toThrow('got "abc"');
    expect(() => readConfig({ PORT: "" })).toThrow();
    expect(() => readConfig({ PORT: "80.5" })).toThrow();
    expect(() => readConfig({ PORT: "70000" })).toThrow();
  });
});
