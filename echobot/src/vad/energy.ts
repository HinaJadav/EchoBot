// RMS = root mean square = "how loud" a chunk is, 0..32768.
// Simple, but it can't tell speech from a fan or a door slam. That is why we use Silero.
export function rms(chunk: Int16Array): number {
  if (chunk.length === 0) {
    return 0;
  }
  let sum = 0;
  for (let i = 0; i < chunk.length; i++) {
    sum += chunk[i] * chunk[i];
  }
  return Math.sqrt(sum / chunk.length);
}
