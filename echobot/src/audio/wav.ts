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
