import { describe, expect, it } from "vitest";
import { PcmPlayer } from "../../public/pcm-play.js";

describe("PcmPlayer", () => {
  it("16 kHz → 48 kHz: 3 output samples per input, blended in between", () => {
    const player = new PcmPlayer(48000);
    player.push(Int16Array.from([0, 3000, 6000]));
    const out = new Float32Array(9);
    player.fill(out);
    const asInt = Array.from(out, (x) => Math.round(x * 32768));
    expect(asInt).toEqual([0, 1000, 2000, 3000, 4000, 5000, 6000, 6000, 6000]);
    expect(player.isPlaying).toBe(false); // all 3 input samples used up
  });

  it("joins chunks smoothly (uses the next chunk's first sample)", () => {
    const player = new PcmPlayer(32000); // step 0.5
    player.push(Int16Array.from([0]));
    player.push(Int16Array.from([2000]));
    const out = new Float32Array(2);
    player.fill(out);
    expect(Math.round(out[1] * 32768)).toBe(1000); // halfway between chunks, no jump
  });

  it("plays silence when empty and after clear()", () => {
    const player = new PcmPlayer(48000);
    player.push(Int16Array.from([16384, 16384]));
    player.clear();
    const out = new Float32Array(4).fill(9);
    player.fill(out);
    expect(Array.from(out)).toEqual([0, 0, 0, 0]);
  });

  it("1 s of audio lasts 1 s at the output rate (right speed)", () => {
    const player = new PcmPlayer(48000);
    player.push(new Int16Array(16000));
    let blocks = 0;
    const out = new Float32Array(128); // one worklet render quantum
    while (player.isPlaying) {
      player.fill(out);
      blocks += 1;
    }
    expect(blocks).toBe(Math.ceil(48000 / 128));
  });
});
