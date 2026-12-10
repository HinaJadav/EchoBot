import { describe, expect, it } from "vitest";
import { SseReader } from "./sse.js";
import { StreamAccumulator } from "./stream-reply.js";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("SseReader", () => {
  it("returns data payloads, skips blank lines and comments", () => {
    const reader = new SseReader();
    const out = reader.push(
      bytes(': keep-alive\n\ndata: {"a":1}\n\ndata: [DONE]\n\n'),
    );
    expect(out).toEqual(['{"a":1}', "[DONE]"]);
  });

  it("waits for the rest of a line cut in half", () => {
    const reader = new SseReader();
    expect(reader.push(bytes('data: {"con'))).toEqual([]);
    expect(reader.push(bytes('tent":"hi"}\n\n'))).toEqual(['{"content":"hi"}']);
  });

  it("joins a Gujarati letter cut between two network chunks", () => {
    const whole = bytes('data: {"t":"ગુ"}\n');
    // "ગ" is 3 bytes in UTF-8: cut after its first byte.
    const cut = whole.indexOf(0xe0) + 1;
    const reader = new SseReader();
    expect(reader.push(whole.slice(0, cut))).toEqual([]);
    expect(reader.push(whole.slice(cut))).toEqual(['{"t":"ગુ"}']);
  });

  it("handles \\r\\n line ends", () => {
    const reader = new SseReader();
    expect(reader.push(bytes("data: x\r\n\r\n"))).toEqual(["x"]);
  });
});

describe("StreamAccumulator", () => {
  it("joins text deltas and returns each new piece", () => {
    const acc = new StreamAccumulator();
    expect(
      acc.add({ choices: [{ delta: { role: "assistant", content: "We " } }] }),
    ).toBe("We ");
    expect(acc.add({ choices: [{ delta: { content: "open." } }] })).toBe(
      "open.",
    );
    expect(acc.add({ choices: [{ delta: {}, finish_reason: "stop" }] })).toBe(
      "",
    );
    expect(acc.result()).toEqual({ text: "We open.", toolCalls: [] });
  });

  it("ignores the usage-only last chunk (choices: [])", () => {
    const acc = new StreamAccumulator();
    expect(acc.add({ choices: [], usage: { total_tokens: 9 } })).toBe("");
  });

  it("joins tool-call argument pieces per index", () => {
    const acc = new StreamAccumulator();
    acc.add({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                function: { name: "getClinicInfo", arguments: "" },
              },
            ],
          },
        },
      ],
    });
    acc.add({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { arguments: '{"topic"' } }],
          },
        },
      ],
    });
    acc.add({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { arguments: ':"hours"}' } }],
          },
        },
      ],
    });
    const reply = acc.result();
    expect(reply.toolCalls).toEqual([
      {
        id: "call_1",
        type: "function",
        function: { name: "getClinicInfo", arguments: '{"topic":"hours"}' },
      },
    ]);
    expect(JSON.parse(reply.toolCalls[0].function.arguments)).toEqual({
      topic: "hours",
    });
  });

  it("throws on an error sent inside the stream", () => {
    const acc = new StreamAccumulator();
    expect(() => acc.add({ error: { message: "overloaded" } })).toThrow(
      "LLM stream error: overloaded",
    );
  });
});
