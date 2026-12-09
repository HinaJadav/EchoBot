import * as ort from "onnxruntime-node";

export const VAD_CHUNK = 512; // samples per chunk at 16 kHz = 32 ms
export const VAD_CHUNK_MS = 32;
const CONTEXT = 64; // samples carried over from the previous chunk

ort.env.logLevel = "error"; // hide onnxruntime's harmless GPU-discovery warnings

// Load once per process (slow, ~2 MB). Every call shares this read-only model.
export async function loadSileroModel(
  file: string,
): Promise<ort.InferenceSession> {
  return ort.InferenceSession.create(file);
}

// One SileroVad per call: it holds that call's memory (state + context).
// Sharing one between calls would mix two people's audio into one memory.
export class SileroVad {
  private readonly model: ort.InferenceSession;
  private state: ort.Tensor = new ort.Tensor(
    "float32",
    new Float32Array(2 * 1 * 128),
    [2, 1, 128],
  );
  private context = new Float32Array(CONTEXT);
  private readonly sampleRate = new ort.Tensor(
    "int64",
    BigInt64Array.from([16000n]),
    [],
  );

  constructor(model: ort.InferenceSession) {
    this.model = model;
  }

  // Returns the chance (0..1) that this 32 ms chunk is speech.
  async probability(chunk: Int16Array): Promise<number> {
    if (chunk.length !== VAD_CHUNK) {
      throw new Error(`Silero needs ${VAD_CHUNK} samples, got ${chunk.length}`);
    }
    // Model input = last 64 samples of the previous chunk + this chunk, as Float32 -1..1.
    const input = new Float32Array(CONTEXT + VAD_CHUNK);
    input.set(this.context);
    for (let i = 0; i < VAD_CHUNK; i++) {
      input[CONTEXT + i] = chunk[i] / 32768;
    }
    this.context = input.slice(-CONTEXT);

    const out = await this.model.run({
      input: new ort.Tensor("float32", input, [1, input.length]),
      state: this.state,
      sr: this.sampleRate,
    });
    this.state = out.stateN as ort.Tensor; // the model's memory, fed back next chunk
    return (out.output.data as Float32Array)[0];
  }
}
