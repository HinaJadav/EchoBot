// WAV = 44-byte header + raw PCM16 samples (mono, little-endian).
export function encodeWav(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const wav = Buffer.alloc(44 + dataBytes);

  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4); // file size minus the first 8 bytes
  wav.write("WAVE", 8, "ascii");

  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16); // size of this fmt chunk
  wav.writeUInt16LE(1, 20); // 1 = plain PCM
  wav.writeUInt16LE(1, 22); // channels: mono
  wav.writeUInt32LE(sampleRate, 24); // wrong value here = wrong speed and pitch
  wav.writeUInt32LE(sampleRate * 2, 28); // bytes per second
  wav.writeUInt16LE(2, 32); // bytes per sample frame
  wav.writeUInt16LE(16, 34); // bits per sample

  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    wav.writeInt16LE(samples[i], 44 + i * 2);
  }
  return wav;
}

export type DecodedWav = { samples: Int16Array; sampleRate: number };

// Reads a PCM16 mono WAV. Walks the chunks instead of assuming a 44-byte header,
// because some encoders (e.g. a TTS API) add extra chunks like "LIST" before "data".
export function decodeWav(wav: Buffer): DecodedWav {
  if (wav.toString("ascii", 0, 4) !== "RIFF") {
    throw new Error("not a WAV file (no RIFF)");
  }
  let sampleRate = 0;
  let pos = 12; // first chunk starts after "RIFF", size, "WAVE"
  while (pos + 8 <= wav.length) {
    const id = wav.toString("ascii", pos, pos + 4);
    const size = wav.readUInt32LE(pos + 4);
    if (id === "fmt ") {
      const channels = wav.readUInt16LE(pos + 10);
      const bits = wav.readUInt16LE(pos + 22);
      if (channels !== 1 || bits !== 16) {
        throw new Error(`need mono 16-bit WAV, got ${channels} ch ${bits}-bit`);
      }
      sampleRate = wav.readUInt32LE(pos + 12);
    }
    if (id === "data") {
      if (sampleRate === 0) {
        throw new Error("WAV data chunk comes before fmt chunk");
      }
      const end = Math.min(pos + 8 + size, wav.length);
      const samples = new Int16Array(Math.floor((end - pos - 8) / 2));
      for (let i = 0; i < samples.length; i++) {
        samples[i] = wav.readInt16LE(pos + 8 + i * 2);
      }
      return { samples, sampleRate };
    }
    pos = pos + 8 + size + (size % 2); // chunks are padded to an even size
  }
  throw new Error("no data chunk in WAV");
}
