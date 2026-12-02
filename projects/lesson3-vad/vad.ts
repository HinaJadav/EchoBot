// vad.ts: re-chunking, energy VAD, Silero VAD and end-of-turn detection
import * as ort from "onnxruntime-node";

// ---------- 1. Rechunker: frames of any size in, fixed-size chunks out ----------
export class Rechunker {
  private buf = new Int16Array(0);
  constructor(private size: number) {}

  push(frame: Int16Array): Int16Array[] {
    const joined = new Int16Array(this.buf.length + frame.length);
    joined.set(this.buf);
    joined.set(frame, this.buf.length);
    const out: Int16Array[] = [];
    let i = 0;
    for (; i + this.size <= joined.length; i += this.size) out.push(joined.slice(i, i + this.size));
    this.buf = joined.slice(i); // keep the leftover for next time
    return out;
  }
}

// ---------- 2. Energy VAD (to understand the idea) ----------
export function rms(frame: Int16Array): number {
  let sum = 0;
  for (const s of frame) sum += s * s;
  return Math.sqrt(sum / frame.length);
}
export const energyProbability = (chunk: Int16Array, threshold = 500) => (rms(chunk) > threshold ? 1 : 0);

// ---------- 3. Silero VAD ----------
// Load the model once per process; create one SileroVad per call (each call needs its own memory).
export async function loadSileroModel(path = "silero_vad.onnx") {
  return ort.InferenceSession.create(path);
}

export class SileroVad {
  static readonly CHUNK = 512;          // samples per chunk at 16 kHz (32 ms)
  private static readonly CONTEXT = 64; // samples carried over from the previous chunk
  private state: ort.Tensor = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
  private context = new Float32Array(SileroVad.CONTEXT);
  private sr = new ort.Tensor("int64", BigInt64Array.from([16000n]), []);

  constructor(private session: ort.InferenceSession) {}

  async probability(chunk: Int16Array): Promise<number> {
    if (chunk.length !== SileroVad.CHUNK) throw new Error(`need ${SileroVad.CHUNK} samples`);
    // input = last 64 samples of the previous chunk + this chunk, as floats
    const x = new Float32Array(SileroVad.CONTEXT + SileroVad.CHUNK);
    x.set(this.context);
    for (let i = 0; i < chunk.length; i++) x[SileroVad.CONTEXT + i] = chunk[i] / 32768;
    this.context = x.slice(-SileroVad.CONTEXT);

    const out = await this.session.run({
      input: new ort.Tensor("float32", x, [1, x.length]),
      state: this.state,
      sr: this.sr,
    });
    this.state = out.stateN as ort.Tensor; // remember for next chunk
    return (out.output.data as Float32Array)[0];
  }
}

// ---------- 4. End-of-turn detection ----------
export type TurnEvent = "speech_start" | "speech_end";

export class TurnDetector {
  private speaking = false;
  private speechMs = 0;
  private silenceMs = 0;

  constructor(
    private opts = {
      startThreshold: 0.5,  // prob above this = speech
      endThreshold: 0.35,   // while speaking, prob must drop below this to count as silence
      minSpeechMs: 200,     // ignore coughs and clicks shorter than this
      endSilenceMs: 600,    // this much silence ends the turn
    },
  ) {}

  get isSpeaking() { return this.speaking; }

  update(prob: number, chunkMs: number): TurnEvent | null {
    const o = this.opts;
    if (!this.speaking) {
      if (prob >= o.startThreshold) {
        this.speechMs += chunkMs;
        if (this.speechMs >= o.minSpeechMs) {
          this.speaking = true;
          this.silenceMs = 0;
          return "speech_start";
        }
      } else {
        this.speechMs = 0; // the burst was too short: start counting again
      }
    } else {
      if (prob < o.endThreshold) {
        this.silenceMs += chunkMs;
        if (this.silenceMs >= o.endSilenceMs) {
          this.speaking = false;
          this.speechMs = 0;
          return "speech_end";
        }
      } else {
        this.silenceMs = 0; // still talking (a short pause doesn't end the turn)
      }
    }
    return null;
  }
}
