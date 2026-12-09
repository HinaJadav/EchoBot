// Frames of any size in, fixed-size chunks out.
// Mic frames are 320 samples (20 ms) but Silero needs 512 (32 ms), so we regroup them.
export class Rechunker {
  private readonly size: number;
  private leftover = new Int16Array(0);

  constructor(size: number) {
    this.size = size;
  }

  push(frame: Int16Array): Int16Array[] {
    // Join what was left last time with the new frame.
    const joined = new Int16Array(this.leftover.length + frame.length);
    joined.set(this.leftover);
    joined.set(frame, this.leftover.length);

    const chunks: Int16Array[] = [];
    let start = 0;
    while (start + this.size <= joined.length) {
      chunks.push(joined.slice(start, start + this.size));
      start += this.size;
    }
    this.leftover = joined.slice(start); // not enough for a chunk yet: keep for next time
    return chunks;
  }
}
