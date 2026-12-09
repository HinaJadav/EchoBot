import fs from "node:fs";
import { describe, it, expect, beforeAll } from "vitest";
import type { InferenceSession } from "onnxruntime-node";
import { loadSileroModel, SileroVad, VAD_CHUNK } from "./silero.js";

// test-data/speech-3s.wav = first 3 s of the lesson 3 sample:
// speech ~0.03-1.95 s, pause ~1.95-2.7 s, speech again from ~2.7 s.
function readWavSamples(file: string): Int16Array {
  const bytes = fs.readFileSync(file);
  return new Int16Array(
    bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.length),
  );
}

let model: InferenceSession;
beforeAll(async () => {
  model = await loadSileroModel("models/silero_vad.onnx"); // once for all tests, like the server
});

async function probabilities(samples: Int16Array): Promise<number[]> {
  const vad = new SileroVad(model);
  const probs: number[] = [];
  for (let i = 0; i + VAD_CHUNK <= samples.length; i += VAD_CHUNK) {
    probs.push(await vad.probability(samples.slice(i, i + VAD_CHUNK)));
  }
  return probs;
}

describe("SileroVad", () => {
  it("says silence is not speech", async () => {
    const probs = await probabilities(new Int16Array(16000)); // 1 s of zeros
    expect(Math.max(...probs)).toBeLessThan(0.1);
  });

  it("says real speech is speech", async () => {
    const speech = readWavSamples("test-data/speech-3s.wav").slice(3200, 28800); // 0.2..1.8 s
    const probs = await probabilities(speech);
    const speechChunks = probs.filter((p) => p > 0.5).length;
    expect(speechChunks / probs.length).toBeGreaterThan(0.9);
  });

  it("rejects a chunk that is not 512 samples", async () => {
    const vad = new SileroVad(model);
    await expect(vad.probability(new Int16Array(320))).rejects.toThrow(
      "needs 512",
    );
  });
});
