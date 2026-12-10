import { describe, expect, it } from "vitest";
import type { ToolCall } from "../providers/providers.js";
import { runToolCall, validateClinicArgs } from "./tools.js";

function call(name: string, args: string): ToolCall {
  return { id: "c1", type: "function", function: { name, arguments: args } };
}

describe("validateClinicArgs", () => {
  it("accepts a known topic", () => {
    expect(validateClinicArgs({ topic: "hours" })).toBe("hours");
  });
  it("explains what is wrong, so the model can retry", () => {
    expect(validateClinicArgs({ topic: "parking" })).toContain('got "parking"');
    expect(validateClinicArgs({})).toContain("got undefined");
    expect(validateClinicArgs([])).toBe("arguments must be a JSON object");
    expect(validateClinicArgs(null)).toBe("arguments must be a JSON object");
  });
});

describe("runToolCall", () => {
  it("returns only the asked topic", async () => {
    expect(
      await runToolCall(call("getClinicInfo", '{"topic":"address"}')),
    ).toEqual({
      address: "Jodhpur Cross Road, Satellite, Ahmedabad",
    });
  });
  it("never throws: bad JSON, bad args, unknown tool become {error}", async () => {
    expect(await runToolCall(call("getClinicInfo", '{"topic":'))).toEqual({
      error: "arguments are not valid JSON",
    });
    expect(await runToolCall(call("getClinicInfo", ""))).toHaveProperty(
      "error",
    );
    expect(await runToolCall(call("deleteAll", "{}"))).toEqual({
      error: "unknown tool deleteAll",
    });
  });
});
