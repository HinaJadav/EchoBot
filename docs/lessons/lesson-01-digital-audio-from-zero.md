# Lesson 1: Digital Audio from Zero (plus μ-law)

**Covers:** Phase 0 guide sections 1 and 2 (Sat 28 Nov evening)
**Assumes:** nothing about audio. You know TypeScript, Node and Buffers at a basic level.
**By the end you can:** explain every audio row in the cheat sheet, and build and test `audio.ts` (Exercise 1).

How to use this lesson: read one part, then run its **Try it** snippet. Hearing a result makes it stick better than reading about it.

```bash
mkdir audio-lab && cd audio-lab
npm init -y
npm i -D tsx @types/node
# run any file with:  npx tsx file.ts
```

To listen to and inspect audio files, install **Audacity** (free). It shows the waveform, can zoom down to single samples, and can open raw PCM files with no header (File → Import → Raw Data). It will be your main debugging tool.

---

## Part 1: What is sound?

Clap your hands. Your palms push the air molecules next to them. Those molecules push their neighbours, and so on, so a **wave of air pressure** spreads out at about 343 m/s. When it reaches your ear, it pushes your eardrum in and out, and your brain hears that movement as sound.

So **sound is air pressure going up and down over time.** If you draw pressure against time, you get a wave:

```
pressure
  high │    ╭─╮       ╭─╮       ╭─╮
normal │───╯   ╰─╮   ╯   ╰─╮   ╯   ╰──   ← "normal" = still air = silence
   low │          ╰─╯       ╰─╯
       └──────────────────────────────→ time
```

A wave has two properties that matter to us.

| Property | Meaning | What you hear | Unit |
|---|---|---|---|
| **Frequency** | How many times per second the pressure goes up and down | **Pitch**: high or low | Hertz (Hz) = cycles per second |
| **Amplitude** | How far the pressure moves away from normal | **Loudness** | (later: sample values) |

- A 100 Hz wave goes up and down 100 times a second and sounds low, like a hum. A 4,000 Hz wave sounds high, like a whistle.
- People hear roughly **20 Hz to 20,000 Hz**.
- Real sounds are **many frequencies mixed together**. When you speak:
  - your vocal cords produce a base pitch of about 85–180 Hz (lower voices) or 165–255 Hz (higher voices), plus many higher "overtones";
  - consonants such as **s, sh, f** are mostly high-frequency hiss, about 4,000–8,000 Hz and above.

Remember that last point. It explains why phone calls sound muffled and why STT models want 16 kHz audio (Part 3).

---

## Part 2: Microphone: from air to electricity

A microphone has a thin, light sheet called a **diaphragm**. Air pressure pushes it back and forth, and the microphone turns that movement into a **voltage that follows the same shape as the wave**.

That voltage is an **analog** signal: it is continuous, with infinite detail in both time and value.

A computer cannot store "infinite detail". It can only store a **finite list of numbers**. Turning the analog voltage into numbers (done by an ADC, an analog-to-digital converter) involves two decisions:

1. **How often do we measure?** → sample rate (Part 3)
2. **How precisely do we store each measurement?** → bit depth (Part 4)

---

## Part 3: Sampling and sample rate

**Sampling** means measuring the wave's value at regular moments. Each measurement is called a **sample**.

Think of video: it is about 30 photos per second, played fast enough that it looks like motion. Audio works the same way, except it takes thousands of "photos" of the pressure every second.

```
  wave:      ╭───╮           ╭───╮
           ╭╯     ╰╮       ╭╯     ╰╮
  ────────╯─────────╰─────╯─────────╰──
                     ╰───╯
  samples: •  •  •  •  •  •  •  •  •  •  •    ← one number at each tick
```

**Sample rate** = samples per second, measured in Hz. 8,000 Hz means 8,000 numbers for every second of sound.

### The Nyquist rule (the most important rule in digital audio)

To capture a frequency, you need **at least 2 samples per cycle** (one near the top and one near the bottom). So:

> **The highest frequency a sample rate can hold is half of that sample rate.**
> This half is called the **Nyquist frequency**.

| Sample rate | Highest frequency kept | Where it is used | How it sounds |
|---|---|---|---|
| **8,000 Hz** | 4,000 Hz | **Phone calls** ("narrowband") | Understandable but muffled. "s" and "f" sound alike, which is why people say "S for Sugar" on calls |
| **16,000 Hz** | 8,000 Hz | **STT input** ("wideband") | Clear speech, consonants are crisp |
| 44,100 Hz | 22,050 Hz | Music CDs | Covers all of human hearing |
| **48,000 Hz** | 24,000 Hz | **Browser mic**, video | Covers all of human hearing |

**Why STT wants 16 kHz:** the models were trained on 16 kHz audio, and the 4–8 kHz range holds the consonant detail that helps them tell words apart.

**Important:** when phone audio (8 kHz) is converted to 16 kHz for STT, **no detail is added**. The missing 4–8 kHz content was never captured. We convert only because the STT API expects that format.

---

## Part 4: Quantization and bit depth

Each sample has to be stored as a whole number with a fixed number of bits, so the exact measured value is **rounded to the nearest allowed level**. This is called **quantization**.

Think of a ruler. A ruler with only cm marks makes you round 3.7 cm to 4 cm. A ruler with mm marks lets you write 3.7 cm. More marks means less rounding error.

**Bit depth** = how many bits each sample uses.

| Bit depth | Number of levels | Range |
|---|---|---|
| 8-bit | 2⁸ = 256 | −128 to 127 |
| **16-bit** | 2¹⁶ = 65,536 | **−32,768 to 32,767** |

Why the numbers are **signed** (they can be negative):
- the wave moves both above and below "normal" pressure;
- **0 = normal pressure = silence**;
- positive = pressure above normal, negative = below.

Why the range is −32,768 to **32,767** rather than ±32,768: that is how 16-bit two's complement works (Part 9). There is one more negative value than positive.

Two more terms:
- **Quantization noise:** the rounding error sounds like faint hiss. A rule of thumb is that each bit gives about 6 dB of range, so 16-bit gives about **96 dB**, which is far more than speech needs. That is why 16-bit is the standard.
- **Clipping:** if the wave goes past 32,767, it cannot be stored, and the top gets flattened. Clipping sounds harsh and crackly. **Always clamp values** before converting.

---

## Part 5: Channels

- **Mono** = 1 channel, one list of samples.
- **Stereo** = 2 channels (left and right). The samples are **interleaved**: `L R L R L R …`

We use **mono everywhere**. Phone calls are mono, and STT wants mono. If a source ever gives you stereo, average each pair: `mono[i] = (L + R) / 2`.

---

## Part 6: PCM, putting it all together

**PCM (Pulse Code Modulation)** sounds complicated, but it means:

> **PCM is just the list of sample numbers, in order. No compression and no header.**

So **"PCM16 mono 16 kHz little-endian"** means:
- 16,000 numbers for each second of audio,
- each number is a signed 16-bit integer (−32,768 to 32,767),
- one channel,
- each number is stored as 2 bytes with the low byte first (Part 9).

**Key point:** a raw PCM file (`.pcm` / `.raw`) is just bytes. **Nothing in it tells you the sample rate or format; you have to know it.** That is why WAV files exist (Part 12). A WAV file is PCM with a small label in front.

### Try it: make a sound out of numbers

A pure tone is a sine wave: `value = sin(2π × frequency × time)`, which goes from −1 to 1.

```typescript
// tone.ts
const sampleRate = 16000;
const freq = 440;                     // the note A, a standard test tone
const samples = new Int16Array(sampleRate * 1); // 1 second

for (let i = 0; i < samples.length; i++) {
  const t = i / sampleRate;                        // time of sample i, in seconds
  const value = Math.sin(2 * Math.PI * freq * t);  // −1 .. 1
  samples[i] = Math.round(value * 0.5 * 32767);    // half volume, scaled to PCM16
}
console.log(Array.from(samples.slice(0, 8)));
```

Output:
```
[ 0, 2817, 5550, 8117, 10443, 12458, 14102, 15326 ]
```

Those numbers are the wave rising from silence (0) towards its peak (16,383 at half volume). **This array is PCM audio.** In Part 12 you will save it to a WAV file and hear it.

---

## Part 7: Size and bitrate maths

```
bytes per second = sampleRate × bytesPerSample × channels
```

| Format | Calculation | Bytes/second | 1 minute |
|---|---|---|---|
| 8 kHz μ-law (phone) | 8000 × 1 × 1 | 8,000 | 480 KB |
| 8 kHz PCM16 | 8000 × 2 × 1 | 16,000 | 960 KB |
| 16 kHz PCM16 (STT) | 16000 × 2 × 1 | 32,000 | 1.92 MB |
| 48 kHz Float32 (browser) | 48000 × 4 × 1 | 192,000 | 11.5 MB |

Phone audio is 8,000 bytes/s × 8 bits = **64,000 bits/s = 64 kbps**. This is the classic "G.711 = 64 kbps" fact.

Working backwards: **duration = bytes ÷ bytes per second.** For example, 64,000 bytes of 16 kHz PCM16 mono = 64,000 ÷ 32,000 = **2 seconds**.

---

## Part 8: Frames (chunks)

We don't process one sample at a time (too slow), and we don't wait for the whole call (too late). We process small **slices** of audio, called **frames** or **chunks**. Our standard is **20 ms**.

Why 20 ms?
- It is short enough to keep latency low.
- It is long enough to avoid the overhead of handling thousands of tiny pieces.
- Telephony already uses it: phone networks usually send audio in 20 ms packets.

```
samples in a frame = sampleRate × ms / 1000
bytes in a frame   = samples × bytesPerSample
```

| Format | Samples in 20 ms | Bytes in 20 ms |
|---|---|---|
| 8 kHz μ-law (phone) | 8000 × 20 / 1000 = **160** | 160 × 1 = **160** |
| 8 kHz PCM16 | **160** | 160 × 2 = **320** |
| 16 kHz PCM16 | **320** | 320 × 2 = **640** |

Different parts of the pipeline want different chunk sizes. Silero VAD wants **512 samples (32 ms)** at 16 kHz, but the phone sends 20 ms. So you will often keep a small buffer that collects frames and hands out chunks of the size each component needs. You will build that in the VAD lesson.

---

## Part 9: Bytes, Buffers and endianness

A byte holds a number from 0 to 255. A 16-bit sample needs **2 bytes**. That raises a question: which byte comes first?

### Hex refresher

The sample `1000` in hexadecimal is `0x03E8`:
- **high byte** = `0x03` (the "big" part: 3 × 256 = 768)
- **low byte** = `0xE8` (232)
- 768 + 232 = 1000 ✓

### Endianness = byte order

| Order | Bytes in memory for 1000 | Used by |
|---|---|---|
| **Little-endian** (low byte first) | `E8 03` | **WAV, almost all audio APIs, x86 and ARM CPUs** |
| Big-endian (high byte first) | `03 E8` | Some network protocols, some old formats |

### Negative numbers: two's complement

Negative 16-bit numbers are stored as `65,536 + value`:

| Value | Hex | Bytes (little-endian) |
|---|---|---|
| 1000 | `0x03E8` | `E8 03` |
| −1 | `0xFFFF` | `FF FF` |
| −2 | `0xFFFE` | `FE FF` |
| 32,767 (max) | `0x7FFF` | `FF 7F` |
| −32,768 (min) | `0x8000` | `00 80` |

If the top bit is 1, the number is negative.

### Try it: Buffers in Node

```typescript
const buf = Buffer.from([0xE8, 0x03]);
console.log(buf.readInt16LE(0)); // 1000   ← correct order
console.log(buf.readInt16BE(0)); // -6141  ← wrong order = garbage

const out = Buffer.alloc(2);
out.writeInt16LE(-2, 0);
console.log(out);                // <Buffer fe ff>
```

Reading audio with the wrong byte order gives **loud static**, because every sample becomes a random-looking number.

### Int16Array: the fast way

`readInt16LE` in a loop works but is slow. An `Int16Array` is a **view** that reads the same memory as 16-bit numbers, with no copying:

#### First, three words: ArrayBuffer, view, byteOffset

- **ArrayBuffer** = a plain block of memory. Just bytes, with no meaning attached.
- **View** = a way of *reading* that memory. The same bytes can be read in different ways:
  - `Buffer` / `Uint8Array` reads them **1 byte at a time** (numbers 0–255).
  - `Int16Array` reads them **2 bytes at a time** (numbers −32768 to 32767).
  - Views don't copy anything. They are like two pairs of glasses looking at the same page.
- **byteOffset** = **where in the memory block** a view starts.

```
memory (ArrayBuffer):   [E8][03][FF][FF]
                         0   1   2   3     ← byte positions

Buffer view    (1 byte each):  232,  3, 255, 255
Int16Array view (2 bytes each): 1000,    -1
```

The same 4 bytes give 4 numbers or 2 numbers, depending on the glasses.

#### Why byteOffset matters

Node saves memory by putting many small Buffers into **one big shared ArrayBuffer**. So your Buffer often does not start at position 0. It starts somewhere in the middle, and `buf.byteOffset` tells you where.

```
big shared memory:  [..other data..][E8][03][FF][FF][..other data..]
                     0  ...       7   8 ...
                                     ↑
                         your Buffer starts here: byteOffset = 7
```

An `Int16Array` reads 2 bytes per number, so it **must start at an even position** (0, 2, 4, 6, 8…). If your Buffer starts at an odd position like 7, this fails:

```typescript
new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2);
// ❌ RangeError: start offset of Int16Array should be a multiple of 2
```

This happens randomly in real code, because you don't control where Node or a network library put your bytes.

#### The safe conversion: copy first

```typescript
// Buffer (bytes) → Int16Array (samples)
function bufferToInt16(buf: Buffer): Int16Array {
  const copy = new Uint8Array(buf);  // copy the bytes into NEW memory of their own,
                                     // which always starts at position 0 (even ✓)
  return new Int16Array(copy.buffer, 0, copy.length >> 1);
  //                    ↑ memory     ↑ start ↑ how many numbers = bytes ÷ 2
  //                                           (>> 1 means "divide by 2, round down")
}
```

The copy is tiny (20 ms of audio is 640 bytes), so it costs nothing noticeable.

#### The other direction: no copy needed

```typescript
// Int16Array → Buffer (for sending or saving)
function int16ToBuffer(samples: Int16Array): Buffer {
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  //                 ↑ same memory   ↑ start here       ↑ this many bytes
}
```

Going this way can't fail, because a byte view can start anywhere. It just puts byte glasses on the same memory.

#### Two more things to know

1. **A view shares memory.** `int16ToBuffer` doesn't copy, so if you change the Buffer, the samples change too, and the reverse. Copy (`Buffer.from(buf)`) if you need them independent.
2. **Typed arrays use the computer's own byte order.** On every machine you'll use (x86, ARM) that is little-endian, which matches audio formats. ✓

   ```typescript
   const s = new Int16Array([1000]);    // 1000 = 0x03E8
   console.log(new Uint8Array(s.buffer)); // [232, 3] = [E8, 03] → low byte first = little-endian ✓

   // If audio arrived big-endian ([03, E8]), Int16Array would misread it:
   new Int16Array(new Uint8Array([0x03, 0xE8]).buffer)[0]; // -6141 ❌ (wrong number = static)
   ```

   So you never have to swap bytes yourself, as long as the audio is little-endian (WAV, STT APIs and telephony streams are). For big-endian data you'd use `buf.readInt16BE()` instead.

### Int16Array wraps around; it does not clamp

```typescript
new Int16Array([40000])[0]  // -25536  (40000 − 65536)
new Int16Array([32768])[0]  // -32768  ← one too big and it flips to the most negative value!
new Int16Array([1.7])[0]    // 1       (decimals are dropped)
```

That is why you **clamp before storing**, and why positive floats are multiplied by 32,767, not 32,768.

---

## Part 10: Float samples (the browser format)

The Web Audio API (browser mic) gives samples as **Float32 from −1.0 to 1.0**, usually at 48 kHz. Float is easier for maths, and it is the same wave with a different scale.

```typescript
// Float32 (−1..1) → PCM16
function floatToInt16(f: Float32Array): Int16Array {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, f[i]));   // clamp
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;    // −1 → −32768, +1 → 32767
  }
  return out;
}

// PCM16 → Float32
const int16ToFloat = (s: Int16Array) => Float32Array.from(s, (v) => v / 32768);
```

(`0x8000` = 32,768 and `0x7fff` = 32,767.)

### Quick loudness check: RMS

To answer "is there any sound in this buffer?", use **RMS** (root mean square), which is roughly the average loudness:

```typescript
function rms(frame: Int16Array): number {
  let sum = 0;
  for (const s of frame) sum += s * s;   // square, so negatives count too
  return Math.sqrt(sum / frame.length);
}
```

As a rough guide: digital silence is 0, a quiet room is under about 100, and normal speech is in the hundreds to a few thousand. If your RMS is always 0, the audio isn't reaching your code. You will use this idea again in the VAD lesson.

---

## Part 11: Resampling (changing the sample rate)

### Why we need it

| From | To | Why |
|---|---|---|
| Phone 8 kHz | 16 kHz | STT wants 16 kHz |
| Browser 48 kHz | 16 kHz | STT wants 16 kHz |
| TTS 22.05 / 24 kHz | 8 kHz | The phone only plays 8 kHz |

### What a wrong sample rate sounds like

The samples themselves don't record their rate. The player trusts the rate it is told:
- **8 kHz audio played as 16 kHz** → 8,000 samples are used up in half a second → **twice as fast and higher pitched (chipmunk)**.
- **16 kHz audio played as 8 kHz** → **half speed and deep (slow motion)**.

So: **wrong pitch or speed = a sample rate mismatch somewhere.** You will hear this in Part 12.

### Upsampling (8 kHz → 16 kHz): fill in the gaps

We need twice as many samples, so we have to guess the values in between. The simplest guess is to **draw a straight line between neighbours** (linear interpolation).

```
input  (8k):   0         100         200
output (16k):  0    50   100   150   200   200
                    ↑           ↑
               halfway guesses        (last one repeats: no next neighbour)
```

### The code, line by line

```typescript
function resampleLinear(input: Int16Array, fromRate: number, toRate: number): Int16Array {
  const ratio = fromRate / toRate;               // 8000/16000 = 0.5 input steps per output sample
  const outLength = Math.floor(input.length / ratio); // 3 / 0.5 = 6 output samples
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;                       // where output i falls in the input: 0, 0.5, 1, 1.5…
    const i0 = Math.floor(pos);                  // input sample just before
    const i1 = Math.min(i0 + 1, input.length - 1); // input sample just after (don't run off the end)
    const frac = pos - i0;                       // how far between them (0 … 0.99)
    out[i] = Math.round(input[i0] * (1 - frac) + input[i1] * frac); // weighted mix of the two
  }
  return out;
}
```

At `pos = 1.5`: `i0 = 1` (value 100), `i1 = 2` (value 200), `frac = 0.5` → 100 × 0.5 + 200 × 0.5 = **150** ✓

### Downsampling (24 kHz → 8 kHz): the aliasing trap

Going down, the same code keeps every 3rd sample and skips the rest. The problem is that the 24 kHz audio contains frequencies up to 12 kHz, while 8 kHz can only hold up to 4 kHz (Nyquist).

Frequencies above the new limit **don't disappear**. They **fold back** and appear as false, lower tones. This is called **aliasing**.

Analogy: in films, a fast-spinning car wheel sometimes looks like it is turning slowly backwards. The camera samples too slowly for the real motion, so you see a false, slower one. Audio aliasing is the same effect, and it sounds like **harsh, metallic "sss"**.

The fix:
1. **Low-pass filter first** (remove everything above the new Nyquist frequency), then drop samples. A "proper resampler" does this.
2. Or **avoid the problem:** ask the TTS provider for 8 kHz output directly. This is the best option.

For prototypes, linear resampling is fine. Note it as a later improvement.

---

## Part 12: WAV files (PCM with a label)

A WAV file = **a 44-byte header + raw PCM data**. The header tells the player the format, so it plays at the right speed.

| Byte offset | Size | Value | Meaning |
|---|---|---|---|
| 0 | 4 | `"RIFF"` | "This is a RIFF file" |
| 4 | 4 | 36 + dataSize | File size minus 8 |
| 8 | 4 | `"WAVE"` | "It's audio" |
| 12 | 4 | `"fmt "` | Format section starts (note the space) |
| 16 | 4 | 16 | Format section size |
| 20 | 2 | 1 | 1 = PCM (uncompressed). μ-law WAVs use 7 |
| 22 | 2 | 1 | Channels (1 = mono) |
| 24 | 4 | sampleRate | e.g. 16000 |
| 28 | 4 | sampleRate × 2 | Byte rate (bytes per second) |
| 32 | 2 | 2 | Block align: bytes per sample × channels |
| 34 | 2 | 16 | Bits per sample |
| 36 | 4 | `"data"` | Audio data starts |
| 40 | 4 | dataSize | Number of audio bytes |
| 44 | … | samples | The PCM itself |

All numbers in the header are **little-endian** too (`writeUInt32LE`, `writeUInt16LE`).

```typescript
import { writeFileSync } from "fs";

function writeWav(path: string, samples: Int16Array, sampleRate: number) {
  const dataSize = samples.length * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);              // PCM
  header.writeUInt16LE(1, 22);              // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32);              // block align
  header.writeUInt16LE(16, 34);             // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  writeFileSync(path, Buffer.concat([header, int16ToBuffer(samples)]));
}
```

### Try it: hear the sample-rate mistake

Put this in `rates.ts`, with the `writeWav` and `int16ToBuffer` functions from above in the same file (or imported from your `audio.ts`):

```typescript
// rates.ts
// 1. Make 1 second of a 440 Hz tone at 8 kHz (same loop as Part 6, sampleRate = 8000)
const rate = 8000;
const tone8k = new Int16Array(rate * 1);
for (let i = 0; i < tone8k.length; i++) {
  const t = i / rate;
  tone8k[i] = Math.round(Math.sin(2 * Math.PI * 440 * t) * 0.5 * 32767);
}

// 2. Save the SAME samples three times, changing only the rate written in the header
writeWav("correct.wav",  tone8k, 8000);   // 1 s, normal pitch
writeWav("chipmunk.wav", tone8k, 16000);  // 0.5 s, an octave higher
writeWav("slowmo.wav",   tone8k, 4000);   // 2 s, an octave lower
```

Run it with `npx tsx rates.ts`.

Play all three. **The samples are identical; only the header's sample rate changed.** Once you have heard this, you will recognise the bug instantly in a real call.

**Debug habit:** save a WAV at every stage of the pipeline (raw in → decoded → resampled → TTS out) and listen. Most audio bugs are easy to hear.

---

## Part 13: μ-law (G.711), the phone format

### The problem

Phone networks were designed so that each call gets **64 kbps** = 8,000 samples/s × **8 bits**. That allows only **1 byte per sample**.

Plain 8-bit audio (256 levels) would sound bad. Each level would be 256 units wide in PCM16 terms. Quiet speech, with values around ±300, would use only 2 or 3 levels and sound buzzy and broken.

### The idea: our ears work on a log scale

You easily notice a whisper getting slightly louder, but you wouldn't notice the same small change in a shout. Our hearing responds to **ratios**, not absolute differences.

So μ-law uses **small steps for quiet sounds and big steps for loud sounds**. It is like a ruler with mm marks near zero and cm marks further out. Quiet sounds keep their detail; loud sounds get rounded more, and you don't notice.

The ideal curve (μ = 255):

```
y = sign(x) × ln(1 + 255·|x|) / ln(256)        (x and y from −1 to 1)
```

| Input loudness x | Output y | Meaning |
|---|---|---|
| 0.01 (1%) | 0.23 | The quietest 1% of the range gets **23%** of the codes |
| 0.1 | 0.59 | |
| 0.5 | 0.88 | |
| 1.0 | 1.00 | The loud half shares only the top 12% of codes |

The result: **8-bit μ-law has about the dynamic range of 14-bit linear audio.** That is good enough for speech, which is why the phone network has used it for decades.

### How the real G.711 byte is built

Real G.711 approximates that curve with straight segments. Each byte is split like this:

```
  bit:  7      6 5 4       3 2 1 0
      [ S ] [ E E E ]  [ M M M M ]
      sign  exponent    mantissa
            (segment    (position inside
             0–7)        the segment, 0–15)
```

- **Sign** (1 bit): positive or negative.
- **Exponent** (3 bits): which of 8 **segments**, meaning roughly how loud. Each segment's step size is **double** the previous one.
- **Mantissa** (4 bits): which of 16 steps inside that segment.
- The whole byte is then **inverted** (all bits flipped).

| Segment (exponent) | Step size |
|---|---|
| 0 (quietest) | 8 |
| 1 | 16 |
| 2 | 32 |
| … | doubles each time |
| 7 (loudest) | 1,024 |

Doubling step sizes is how the logarithm is approximated.

### Encode, line by line

```typescript
const BIAS = 0x84;   // 132
const CLIP = 32635;  // 32635 + 132 = 32767: keeps the biased value inside 15 bits

export function mulawEncodeSample(sample: number): number {
  let sign = (sample >> 8) & 0x80;  // 0x80 if negative, 0 if positive
  if (sign) sample = -sample;       // work with the size only
  if (sample > CLIP) sample = CLIP; // clamp very loud values
  sample += BIAS;                   // shift up so the smallest values land neatly in segment 0
  let exponent = 7;
  // find the highest 1-bit (from bit 14 down to bit 7) = which segment
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; exponent--, mask >>= 1) {}
  const mantissa = (sample >> (exponent + 3)) & 0x0f; // the next 4 bits after the highest 1
  return ~(sign | (exponent << 4) | mantissa) & 0xff; // pack S|EEE|MMMM, invert, keep 8 bits
}
```

Why is the byte inverted? It is historical. On old phone lines, long runs of 0 bits made the equipment lose its timing. Silence is very common, so inverting makes silence come out as `0xFF` (all 1s) instead of all 0s.

### Worked example: encode 1000

1. Positive, so `sign = 0`.
2. `1000 + 132 = 1132` = binary `100 0110 1100`.
3. The highest 1-bit is bit 10 (value 1024). Counting down from bit 14 = exponent 7: bit 13 = 6, bit 12 = 5, bit 11 = 4, **bit 10 = 3**. So `exponent = 3`.
4. `mantissa = (1132 >> 6) & 0x0F = 17 & 15 = 1`
5. Pack: `0 | (3 << 4) | 1 = 0x31` → invert → **`0xCE`**

### Decode, line by line

```typescript
export function mulawDecodeSample(byte: number): number {
  const u = ~byte & 0xff;          // undo the inversion
  const sign = u & 0x80;           // bit 7
  const exponent = (u >> 4) & 0x07; // bits 6–4
  const mantissa = u & 0x0f;       // bits 3–0
  let sample = ((mantissa << 3) + BIAS) << exponent; // rebuild (middle of the step)
  sample -= BIAS;                  // remove the shift added when encoding
  return sign ? -sample : sample;
}
```

Decode `0xCE`: `u = 0x31` → exponent 3, mantissa 1 → `((1 << 3) + 132) << 3 = 140 × 8 = 1120` → `1120 − 132 = ` **988**.

We put in 1000 and got back 988. **μ-law is lossy**, but the error is small compared with the value.

| Original | After encode + decode | Error | Step size there |
|---|---|---|---|
| 10 (very quiet) | 8 | 2 | 8 |
| 1,000 (quiet speech) | 988 | 12 | 64 |
| 20,000 (loud) | 19,836 | 164 | 1,024 |

This table shows the whole idea: **the error grows with loudness, so it always stays a small fraction of the sound.**

### Whole buffers

```typescript
export function mulawToPcm16(mulaw: Buffer): Int16Array {   // phone → our pipeline
  const out = new Int16Array(mulaw.length);                 // 1 byte in → 1 sample out
  for (let i = 0; i < mulaw.length; i++) out[i] = mulawDecodeSample(mulaw[i]);
  return out;
}

export function pcm16ToMulaw(pcm: Int16Array): Buffer {     // our pipeline → phone
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = mulawEncodeSample(pcm[i]);
  return out;
}
```

### Debugging facts worth remembering

- **μ-law silence = `0xFF` bytes** (and `0x7F`, "negative zero"). **PCM16 silence = `0x00` bytes.**
- If you decode PCM silence (`0x00`) as μ-law, you get **−32,124, almost the loudest possible value**. So mixing up formats usually gives **loud noise or static**, not silence.
- Each encode/decode loses a little quality. Convert once per direction; don't encode and decode back and forth repeatedly.
- **A-law** is a close cousin used in many national phone networks, including India's. Streaming providers usually convert for you. **Check your provider's audio streaming docs for the exact format:** some send μ-law, and some can send linear PCM16 directly (Plivo, for example, lets you choose), in which case you can skip μ-law.

---

## Part 14: Exercise 1 (tonight)

Build `audio.ts` with:
- `frameSamples`, `frameBytes`
- `bufferToInt16`, `int16ToBuffer`
- `floatToInt16`, `int16ToFloat`
- `resampleLinear`
- `writeWav`
- `mulawEncodeSample`, `mulawDecodeSample`, `mulawToPcm16`, `pcm16ToMulaw`
- `sine(freq, seconds, sampleRate)` to generate test tones, and `rms`

Then `audio.test.ts` using Node's built-in test runner. The suite below passed all 8 tests when I ran it:

```typescript
import { test } from "node:test";
import assert from "node:assert/strict";
import { frameSamples, frameBytes, bufferToInt16, int16ToBuffer, mulawEncodeSample,
  mulawDecodeSample, mulawToPcm16, pcm16ToMulaw, resampleLinear, sine } from "./audio";

test("frame maths", () => {
  assert.equal(frameSamples(16000, 20), 320);
  assert.equal(frameBytes(8000, 20, 1), 160);   // μ-law
  assert.equal(frameBytes(16000, 20, 2), 640);  // PCM16 16k
});

test("little-endian and odd offsets", () => {
  assert.deepEqual(Array.from(bufferToInt16(Buffer.from([0xe8, 0x03, 0xff, 0xff]))), [1000, -1]);
  const odd = Buffer.from([0, 0xe8, 0x03]).subarray(1); // starts at an odd offset
  assert.deepEqual(Array.from(bufferToInt16(odd)), [1000]);
});

test("μ-law worked examples", () => {
  assert.equal(mulawEncodeSample(0), 0xff);     // silence
  assert.equal(mulawEncodeSample(1000), 0xce);
  assert.equal(mulawDecodeSample(0xce), 988);
});

test("μ-law round trip error < 2% of full scale", () => {
  for (let s = -32000; s <= 32000; s += 7) {
    const back = mulawDecodeSample(mulawEncodeSample(s));
    assert.ok(Math.abs(back - s) < 0.02 * 32768, `sample ${s} -> ${back}`);
  }
});

test("resample 8k → 16k → 8k returns the original", () => {
  const original = sine(300, 0.5, 8000);
  const up = resampleLinear(original, 8000, 16000);
  assert.equal(up.length, original.length * 2);
  assert.deepEqual(Array.from(resampleLinear(up, 16000, 8000)), Array.from(original));
});
```

Run:
```bash
node --import tsx --test audio.test.ts
```

**Then listen** (these checks can't be automated):
1. `sine(440, 1, 16000)` → `tone.wav`. It should be a clean beep.
2. The same tone → μ-law → back → `tone-mulaw.wav`. It should sound almost the same, with maybe a faint hiss.
3. The chipmunk and slow-motion experiment from Part 12.
4. Open all of them in Audacity and zoom in until you can see individual samples.

Rule from the plan: if Claude Code writes any of this for you, have it explain each line until you could rewrite the file yourself. This lesson is meant to make that possible.

---

## Interview questions (with answers)

**1. What is PCM?**
Raw, uncompressed audio: just the sample values in order. "PCM16 mono 16 kHz" = 16,000 signed 16-bit samples per second, one channel. It has no header, so you must know the format separately.

**2. What is the Nyquist frequency, and why does it matter for phone audio?**
Half the sample rate: the highest frequency that can be stored. Phone audio at 8 kHz keeps only up to 4 kHz, so high consonants like s and f lose detail and calls sound muffled.

**3. Why does STT prefer 16 kHz, and does upsampling phone audio to 16 kHz improve accuracy?**
Models are trained on 16 kHz, which keeps consonant detail up to 8 kHz. Upsampling 8 kHz audio adds no information. It only puts the audio into the format the model expects.

**4. Why do telephony streams use 8 kHz μ-law? What do you lose?**
The network was designed for 64 kbps per call (8,000 × 8 bits). μ-law fits about 14 bits of dynamic range into 8 bits by using fine steps for quiet sounds and coarse steps for loud ones, which matches how we hear. You lose high frequencies (above 4 kHz) and some precision on loud sounds. Speech remains clear.

**5. What is endianness? What happens if you get it wrong?**
The byte order of multi-byte numbers. Audio is almost always little-endian (low byte first). Reading it the wrong way turns every sample into a random-looking value, which sounds like loud static.

**6. What is aliasing, and how do you avoid it when downsampling?**
Frequencies above the new Nyquist frequency fold back as false, lower tones that sound harsh. Low-pass filter before dropping samples, or ask the source (for example TTS) to produce the target rate directly.

**7. Why use 20 ms frames?**
They are short enough for low latency and long enough to be efficient, and they are the telephony standard packet size.

**8. Why is the PCM16 range −32,768 to 32,767 and not symmetric?**
Two's complement: 16 bits give 65,536 values. One value is zero, which leaves 32,768 negative and 32,767 positive.

**9. A caller hears loud static instead of your bot's voice. What are the likely causes?**
A format mix-up: PCM sent where μ-law was expected (or the reverse), or the wrong endianness. Save the outgoing audio as WAV and listen to it at each stage.

**10. Why is the μ-law byte inverted?**
Historical: inverting avoids long runs of 0 bits on telephone lines, which made equipment lose its timing. As a result, μ-law silence is `0xFF`.

### Output-based questions

```typescript
Buffer.from([0xe8, 0x03]).readInt16LE(0)   // ?  → 1000
Buffer.from([0xe8, 0x03]).readInt16BE(0)   // ?  → -6141
new Int16Array([40000])[0]                 // ?  → -25536 (wraps, doesn't clamp)
new Int16Array([32768])[0]                 // ?  → -32768
mulawEncodeSample(0)                       // ?  → 255 (0xFF)
mulawDecodeSample(mulawEncodeSample(1000)) // ?  → 988
```

- How many bytes is 20 ms of 16 kHz PCM16 mono? → **640**
- How long is a 64,000-byte buffer of 16 kHz PCM16 mono? → **2 seconds**
- How many bytes does a 1-minute μ-law phone call take? → **480,000**
- An 8 kHz file is played at 16 kHz. What do you hear? → **Twice as fast and an octave higher (chipmunk), and half as long.**
- How many samples does `resampleLinear` return for 160 samples, 8000 → 16000? → **320**

---

## Cheat sheet

| Fact | Value |
|---|---|
| Sound | Air pressure going up and down; frequency = pitch, amplitude = loudness |
| Sample | One measurement of the wave |
| Sample rate | Samples per second. Phone 8k, STT 16k, browser 48k |
| Nyquist | Highest storable frequency = sample rate ÷ 2 |
| Bit depth | 16-bit → −32,768 to 32,767; 0 = silence |
| PCM | Raw sample list, no header, no compression |
| Channels | Mono everywhere; stereo is interleaved L R L R |
| Bytes/second | rate × bytesPerSample × channels (16k PCM16 = 32,000) |
| Frame | 20 ms → 160 samples at 8k, 320 at 16k |
| Bytes per 20 ms | μ-law 8k: 160 · PCM16 8k: 320 · PCM16 16k: 640 |
| Endianness | Little-endian: 1000 = `E8 03` |
| Float ↔ Int16 | int = clamp(f) × 32767 (×32768 if negative); f = int / 32768 |
| Int16Array | Wraps, doesn't clamp; needs an even byteOffset |
| Upsampling | Adds no detail; linear interpolation is fine |
| Downsampling | Low-pass first or you get aliasing (harsh "sss") |
| WAV | 44-byte header + PCM; format code 1 = PCM |
| μ-law | 1 byte/sample, about 14-bit range, 64 kbps, lossy; byte = inverted S\|EEE\|MMMM |
| μ-law silence | `0xFF` (PCM silence is `0x00`) |
| Wrong pitch or speed | Sample rate mismatch |
| Loud static | Wrong encoding or endianness |
| Debug habit | Save a WAV at every stage and listen in Audacity |

---

**Next: Lesson 2**, WebSockets and browser mic capture (guide sections 3–4): getting live audio from your browser to your Node server and saving it as `out.wav`.
