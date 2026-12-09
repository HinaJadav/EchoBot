import { describe, it, expect } from "vitest";
import { parseMessage } from "./messages.js";

describe("parseMessage", () => {
  it("accepts an object with a string type", () => {
    const msg = parseMessage('{"type":"hello","from":"browser"}');
    expect(msg).toEqual({ type: "hello", from: "browser" });
  });

  it("rejects text that is not JSON", () => {
    expect(parseMessage("hello?")).toBeNull();
  });

  it("rejects JSON that is not an object", () => {
    expect(parseMessage("5")).toBeNull();
    expect(parseMessage("null")).toBeNull();
    expect(parseMessage('["hello"]')).toBeNull();
  });

  it("rejects an object without a string type", () => {
    expect(parseMessage("{}")).toBeNull();
    expect(parseMessage('{"type":5}')).toBeNull();
  });
});
