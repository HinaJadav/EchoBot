// Collects the audio of one utterance (one sentence the caller says).
//
// Problem: "speech_start" fires only after minSpeechMs of speech (+ the model's lag),
// so the first ~200-300 ms of the first word were already gone.
// Fix: always keep the last few chunks (pre-roll); on start, the utterance begins with them.
export class UtteranceCollector {
  private readonly preRollChunks: number;
  private preRoll: Int16Array[] = [];
  private current: Int16Array[] | null = null; // null = not inside an utterance

  constructor(preRollChunks: number) {
    this.preRollChunks = preRollChunks;
  }

  get isCollecting(): boolean {
    return this.current !== null;
  }

  // Call for every chunk, in order, before handling its turn event.
  add(chunk: Int16Array): void {
    if (this.current !== null) {
      this.current.push(chunk);
      return;
    }
    this.preRoll.push(chunk);
    if (this.preRoll.length > this.preRollChunks) {
      this.preRoll.shift(); // drop the oldest: keep only the last N
    }
  }

  // The chunks of the utterance so far (pre-roll included). Streaming STT sends
  // these at speech_start, then each new chunk as it comes.
  collected(): Int16Array[] {
    return [...(this.current ?? [])];
  }

  start(): void {
    this.current = this.preRoll; // the pre-roll already holds the chunk that triggered start
    this.preRoll = [];
  }

  // Returns the whole utterance as one Int16Array and goes back to pre-roll mode.
  end(): Int16Array {
    const chunks = this.current ?? [];
    this.current = null;
    let total = 0;
    for (const chunk of chunks) {
      total += chunk.length;
    }
    const samples = new Int16Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    return samples;
  }
}
