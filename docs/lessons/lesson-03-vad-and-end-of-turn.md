# Lesson 3: VAD and End-of-Turn Detection

**Covers:** Phase 0 guide section 5
**Builds on:** Lesson 1 (PCM16, RMS, frames) and Lesson 2 (mic → WebSocket → server)
**By the end you can:** explain how a voice bot knows when you started and stopped talking, run Silero VAD in Node, and print `speech_start` / `speech_end` live while you talk, saving each sentence as its own WAV (Exercise 3).

```bash
cd audio-lab
npm i onnxruntime-node
```

Download the model file `silero_vad.onnx` from the Silero VAD GitHub repo (`src/silero_vad/data/silero_vad.onnx`, about 2 MB) and put it in your `ex3/` folder.

---

## Part 1: The problem

In a human conversation, you know when it's your turn: the other person stops, pauses, and the sentence sounded finished. A voice bot only receives a stream of numbers, 50 frames a second. It has to answer two questions:

| Question | Name | Asked | Example answer |
|---|---|---|---|
| "Is someone speaking **in this 32 ms**?" | **VAD** (voice activity detection) | For every chunk | "Yes, 0.92 likely" |
| "Has the caller **finished their turn**?" | **End-of-turn detection** | Across many chunks | "Yes, they've been quiet for 600 ms" |

VAD is the building block; end-of-turn is the decision built on top of it.

Why this matters so much:
- **Decide too early** and the bot cuts the caller off mid-sentence: "Mare kale… " → bot jumps in.
- **Decide too late** and the bot feels slow: every turn adds that wait to the latency the caller feels.
- **React to noise** and a cough, a fan or a TV makes the bot think someone spoke.

```
 audio:   ▁▁▁▂▇█▇▆▇█▅▂▁▁▇█▇▆▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁
 VAD:     . . . S S S S S S S . . S S S S . . . . . . . . . . . . .   (S = speech chunk)
 turn:          ↑ speech_start                    ↑ speech_end
                                  ↑ short pause:              (after 600 ms of silence)
                                    NOT the end of the turn
```

---

## Part 2: Energy VAD (the simple idea)

Speech is louder than silence. So measure the loudness of each chunk with **RMS** (Lesson 1, Part 10) and compare it with a threshold:

```typescript
function rms(frame: Int16Array): number {
  let sum = 0;
  for (const s of frame) sum += s * s;
  return Math.sqrt(sum / frame.length);
}
const isSpeech = (chunk: Int16Array) => rms(chunk) > 500; // tune per mic and room
```

This works in a quiet room. It fails in real life because **noise is also loud**:
- a ceiling fan, traffic, a TV, a pressure cooker all push RMS above 500;
- a soft-spoken caller may stay below it;
- every phone and room needs a different threshold.

**Energy VAD measures loudness, not voice.** That's the core problem.

---

## Part 3: Silero VAD (what we ship)

Silero VAD is a small **neural network** (about 2 MB) trained on thousands of hours of speech and noise in many languages. Instead of "loud or quiet", it answers "**how much does this sound like a human voice?**" as a probability from 0 to 1.

For every 32 ms chunk you give it, Silero returns **one number**: how confident it is that the chunk contains a human voice.

| Probability | Meaning | Typical sounds |
|---|---|---|
| **0.0–0.3** | Almost certainly not speech | Silence, fan, traffic, a beep, music |
| **0.3–0.7** | Unsure | The very start or end of a word, a breath, a whisper, muffled speech |
| **0.9–1.0** | Clearly speech | The middle of words |

**0.5 is the usual threshold**: at or above it, we treat the chunk as speech.

### What the numbers really look like

I fed Silero real audio and printed its answer for each chunk:

| Audio | Average | Highest |
|---|---|---|
| Digital silence | 0.02 | 0.04 |
| Loud hiss (as loud as speech) | 0.01 | 0.06 |
| 440 Hz beep | 0.001 | 0.003 |

Even very loud noise scores near 0, because Silero recognises *voice*, not *loudness*. That's the big difference from energy VAD.

And here is one real sentence, chunk by chunk:

```
time (s):  0.00  0.03  0.06  0.10 … 1.89  1.92  1.95  1.98  2.02 … 2.66  2.69  2.72  2.75
prob:      0.66  0.92  0.98  1.00 … 1.00  0.91  0.32  0.10  0.06 … 0.00  0.41  0.98  1.00
           └ word starts: rises fast ┘     └ sentence ends: drops to 0 ┘   └ next sentence ┘
```

Notice three things:
1. **Inside speech it sits at 0.98–1.00**, even between words.
2. **At the edges it passes through the middle** (0.66, 0.41, 0.32). Those in-between values are why we need rules on top (Part 5) rather than reacting to every single chunk.
3. **In the gap between sentences it's 0.00**. The model is very sure there's no voice.

It runs on the CPU, in Node, through **ONNX Runtime**. ONNX is a standard file format for trained models, and `onnxruntime-node` is the library that runs those files. You don't need to know how the network works inside, only its inputs and outputs.

### Inputs and outputs

| Name | What it is | Shape |
|---|---|---|
| `input` (in) | 64 samples from the previous chunk + 512 new samples, as floats (−1..1) | [1, 576] |
| `state` (in) | The model's memory from the previous chunk | [2, 1, 128] |
| `sr` (in) | Sample rate: 16000 | scalar |
| `output` (out) | Speech probability for this chunk | [1, 1] |
| `stateN` (out) | Updated memory, to pass in next time | [2, 1, 128] |

Three ideas here are new.

**1. Fixed chunk size: 512 samples.** At 16 kHz that's 32 ms. The model only accepts this size, so our 20 ms frames (320 samples) must be re-grouped (Part 4).

**2. State = the model's memory.** Whether a sound is speech depends on what came just before it. The model returns its memory (`stateN`) with each answer, and you pass it back in with the next chunk. Two rules follow:
- **Each call needs its own state.** If two calls shared one, call A's memory would leak into call B's decisions.
- **Load the model once** for the whole server (it's the same for everyone), but create one `SileroVad` object per call.

**3. Context: 64 samples from the previous chunk.** Silero's own code glues the last 64 samples of the previous chunk onto the front of each new chunk, so the model sees across the boundary. Without it, accuracy drops. (The original Phase 0 guide's code left this out.)

### The code

```typescript
import * as ort from "onnxruntime-node";

export async function loadSileroModel(path = "silero_vad.onnx") {
  return ort.InferenceSession.create(path);           // once per server
}

export class SileroVad {                               // one per call
  static readonly CHUNK = 512;          // samples per chunk at 16 kHz (32 ms)
  private static readonly CONTEXT = 64; // samples carried over from the previous chunk
  private state = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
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
```

Line notes:
- **`ort.Tensor(type, data, shape)`** wraps a typed array so the model can read it. "Tensor" just means a multi-dimensional array.
- **`chunk[i] / 32768`**: the model wants floats from −1 to 1 (Lesson 1, Part 10).
- **`BigInt64Array` and `16000n`**: the model wants a 64-bit integer, and JS needs BigInt for that. The `n` makes `16000n` a BigInt.
- **`this.context = x.slice(-64)`**: save the last 64 samples for the next call.
- **`this.state = out.stateN`**: save the memory for the next call.

**Speed:** I measured **0.23 ms per 32 ms chunk** on one CPU core, under 1% of real time. One server core could run VAD for a hundred calls at once.

---

## Part 4: Re-chunking 320 → 512

The mic sends 320-sample frames, but Silero wants 512-sample chunks. 512 isn't a multiple of 320, so we keep a small buffer: add each frame, cut out as many 512-sample chunks as possible, and keep the leftover for next time.

```
frames in:   [320][320][320][320][320] …
buffer:      320 → 640 → cut 512, keep 128 → 448 → 768 → cut 512, keep 256 → …
chunks out:          [512]                         [512]
```

```typescript
export class Rechunker {
  private buf = new Int16Array(0);
  constructor(private size: number) {}

  push(frame: Int16Array): Int16Array[] {
    const joined = new Int16Array(this.buf.length + frame.length); // leftover + new frame
    joined.set(this.buf);
    joined.set(frame, this.buf.length);
    const out: Int16Array[] = [];
    let i = 0;
    for (; i + this.size <= joined.length; i += this.size) out.push(joined.slice(i, i + this.size));
    this.buf = joined.slice(i); // keep the leftover for next time
    return out;
  }
}
```

`push` can return 0, 1 or occasionally 2 chunks, so always loop over the result. On a phone call you'll use the same class to go from 8 kHz phone frames to whatever each component needs.

---

## Part 5: From probabilities to turns

A raw probability flickers: 0.9, 0.95, 0.4, 0.88, 0.2, 0.1, 0.1… We turn that into two clean events, `speech_start` and `speech_end`, with a small **state machine**.

```
                 prob ≥ 0.5 for ≥ 200 ms
   ┌───────────┐ ─────────────────────────► ┌───────────┐
   │ NOT       │                             │ SPEAKING  │
   │ SPEAKING  │ ◄───────────────────────── │           │
   └───────────┘  prob < 0.35 for ≥ 600 ms   └───────────┘
                      → "speech_end"           (entering → "speech_start")
```

Four settings, each solving a real problem:

| Setting | Default | Solves |
|---|---|---|
| `startThreshold` | 0.5 | What counts as speech |
| `endThreshold` | 0.35 | **Flicker**: once speaking, a dip to 0.45 shouldn't count as silence |
| `minSpeechMs` | 200 ms | **Coughs, clicks, "hmm"**: too short to be a real turn |
| `endSilenceMs` | 600 ms | **Mid-sentence pauses**: a short breath doesn't end the turn |

**Two thresholds (hysteresis):** starting needs ≥ 0.5, but stopping needs < 0.35. A probability wobbling around 0.45 during speech doesn't break the turn. A thermostat works the same way: it turns the heater on at 19 °C and off at 21 °C, so it doesn't click on and off constantly at 20 °C. Silero's own code uses this "threshold − 0.15" rule, and the original guide's single threshold didn't.

```typescript
export type TurnEvent = "speech_start" | "speech_end";

export class TurnDetector {
  private speaking = false;
  private speechMs = 0;
  private silenceMs = 0;

  constructor(
    private opts = { startThreshold: 0.5, endThreshold: 0.35, minSpeechMs: 200, endSilenceMs: 600 },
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
```

Trace it with 32 ms chunks:
- **A cough** (4 chunks ≈ 128 ms above 0.5): `speechMs` reaches 128, then a quiet chunk resets it to 0. No event. ✓
- **"Mare kale… [400 ms pause] …token joie che"**: during the pause, `silenceMs` reaches about 400, then speech returns and resets it to 0. The turn continues. ✓
- **The caller finishes**: 19 quiet chunks ≈ 608 ms ≥ 600 → `speech_end`. ✓

### Choosing `endSilenceMs`

This is the most important setting in the whole pipeline.

| Value | Result |
|---|---|
| 300 ms | Fast, but cuts people off when they pause to think |
| **600 ms** | **Starting point** |
| 1,500 ms | Never cuts anyone off, but every reply feels sluggish |

Indian callers often pause mid-sentence ("Mare… kale… savare…"), especially when giving names, dates or numbers. Start at 600 ms and tune using real recordings, not guesses.

**Remember the latency cost:** `speech_end` fires `endSilenceMs` after the caller actually stopped. That wait is part of what the caller feels, before STT, the LLM or TTS even start (Lesson 5).

**Later improvement (smarter end-of-turn):** look at the words, not just the silence. If the transcript so far looks complete ("Kale savare token joie che."), end the turn after ~300 ms. If it looks unfinished ("Mare…"), wait up to ~1,200 ms. This combines VAD with the STT transcript from Lesson 4.

---

## Part 6: Energy vs Silero, tested

I ran the same 20 seconds of real speech through both, then again with loud fan-like noise added (noise RMS about 1,700, close to the speech level):

| Test | Energy VAD | Silero VAD |
|---|---|---|
| Clean speech | Found turns, but started late (0.80 s vs 0.22 s) and split one turn into extra pieces | Clean turns: 0.22–2.56 s, 2.94–7.42 s, 9.57 s → |
| **Speech + noise** | **One "speech_start" at 0.22 s and never ended**: the noise kept it "speaking" forever | Almost the same turns as clean: 0.29–2.56 s, 2.94–7.39 s, 9.57–18.34 s |

That's exactly the failure you'd hear on a real call: with energy VAD in a noisy room, the bot would **never reply**, because it would think the caller never stopped talking.

---

## Part 7: Putting it into the server

Three practical problems show up when you connect VAD to the live stream.

### Problem 1: async + ordering

`vad.probability()` is async. WebSocket messages keep arriving while it runs. If two frames are processed at the same time, the model's state and the turn detector get updated out of order, and results become random.

**Fix: a promise queue.** Each frame waits for the previous one to finish:

```typescript
private queue = Promise.resolve();

onAudio(buf: Buffer) {
  const frame = /* Buffer → Int16Array (Lesson 1) */;
  this.queue = this.queue.then(() => this.process(frame)).catch(console.error);
}
```

`this.queue` is always "the work so far". Each new frame is chained onto the end, so frames are processed one at a time, in arrival order.

### Problem 2: the first word gets cut off

`speech_start` fires **after** 200 ms of speech (`minSpeechMs`), plus chunk delay. If you only start recording at `speech_start`, the utterance begins in the middle of the first word, and STT may mishear it.

**Fix: a pre-roll buffer.** Always keep the last 400 ms of audio. On `speech_start`, start the utterance with that buffer:

```
 audio:   …quiet…[Ma][re][ ka][le] …
 events:                   ↑ speech_start (fires ~200 ms in)
 pre-roll: └── last 400 ms ──┘ → copied into the utterance, so "Ma" isn't lost
```

### Problem 3: the call ends mid-sentence

If the caller hangs up while speaking, `speech_end` never fires. On `close`, save whatever is in the utterance.

---

## Part 8: Exercise 3: live speech_start / speech_end

Folder layout (reuses Exercise 2's page):

```
audio.ts                 (Lesson 1)
ex2/public/index.html    (Lesson 2)
ex2/public/mic-processor.js
ex3/vad.ts               (Rechunker, SileroVad, TurnDetector: Parts 3–5)
ex3/server.ts
ex3/silero_vad.onnx
```

### `ex3/server.ts`

```typescript
import http from "http";
import { readFileSync } from "fs";
import { join } from "path";
import { WebSocketServer } from "ws";
import * as ort from "onnxruntime-node";
import { writeWav } from "../audio";
import { Rechunker, SileroVad, TurnDetector, loadSileroModel } from "./vad";

const PORT = 8080;
const PREROLL_FRAMES = 20; // 20 × 20 ms = 400 ms of audio kept from before speech_start

// Serve the page from Exercise 2 (same index.html and mic-processor.js)
const files: Record<string, string> = { "/": "index.html", "/mic-processor.js": "mic-processor.js" };
const server = http.createServer((req, res) => {
  const name = files[req.url ?? ""];
  if (!name) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": name.endsWith(".js") ? "text/javascript" : "text/html" });
  res.end(readFileSync(join(__dirname, "..", "ex2", "public", name)));
});

class CallSession {
  private rechunk = new Rechunker(SileroVad.CHUNK);
  private vad: SileroVad;
  private turns = new TurnDetector();
  private preroll: Int16Array[] = [];   // the last few frames, always
  private utterance: Int16Array[] = []; // frames of the current turn
  private queue = Promise.resolve();    // process frames strictly one after another
  private audioMs = 0;                  // position in the audio stream
  private count = 0;

  constructor(model: ort.InferenceSession, private id: number) {
    this.vad = new SileroVad(model);    // own memory per call
  }

  onAudio(buf: Buffer) {
    const copy = new Uint8Array(buf);
    const frame = new Int16Array(copy.buffer, 0, copy.length >> 1);
    this.queue = this.queue.then(() => this.process(frame)).catch((e) => console.error(e));
  }

  private async process(frame: Int16Array) {
    this.audioMs += (frame.length / 16000) * 1000;

    // 1. Keep audio: always in the pre-roll, and in the utterance while speaking
    this.preroll.push(frame);
    if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
    if (this.turns.isSpeaking) this.utterance.push(frame);

    // 2. Run VAD on every complete 512-sample chunk
    for (const chunk of this.rechunk.push(frame)) {
      const prob = await this.vad.probability(chunk);
      const event = this.turns.update(prob, 32);
      if (event === "speech_start") {
        this.utterance = [...this.preroll]; // include the start of the word
        this.log("speech_start");
      }
      if (event === "speech_end") this.saveUtterance();
    }
  }

  end() {
    // call hung up mid-sentence: save what we have
    this.queue = this.queue.then(() => { if (this.turns.isSpeaking) this.saveUtterance(); });
  }

  private saveUtterance() {
    const total = this.utterance.reduce((n, f) => n + f.length, 0);
    const all = new Int16Array(total);
    let o = 0;
    for (const f of this.utterance) { all.set(f, o); o += f.length; }
    const file = `utt-${this.id}-${++this.count}.wav`;
    writeWav(file, all, 16000);
    this.log(`speech_end   → ${file} (${(total / 16000).toFixed(2)} s)`);
    this.utterance = [];
  }

  private log(msg: string) {
    console.log(`[call ${this.id}] ${(this.audioMs / 1000).toFixed(2)}s  ${msg}`);
  }
}

(async () => {
  const model = await loadSileroModel(join(__dirname, "silero_vad.onnx")); // load once
  const wss = new WebSocketServer({ server });
  let nextId = 1;
  wss.on("connection", (ws) => {
    const session = new CallSession(model, nextId++);
    ws.on("message", (data, isBinary) => { if (isBinary) session.onAudio(data as Buffer); });
    ws.on("close", () => { session.end(); console.log("call ended"); });
    ws.on("error", console.error);
  });
  server.listen(PORT, () => console.log(`open http://localhost:${PORT}`));
})();
```

### Expected output

I tested it by streaming 20 s of real speech into it:

```
[call 1] 0.24s  speech_start
[call 1] 2.56s  speech_end   → utt-1-1.wav (2.56 s)
[call 1] 2.96s  speech_start
[call 1] 7.44s  speech_end   → utt-1-2.wav (4.88 s)
[call 1] 9.58s  speech_start
call ended
[call 1] 20.00s  speech_end   → utt-1-3.wav (10.82 s)
```

### What to try

Run `npx tsx ex3/server.ts`, open `http://localhost:8080`, click Start, then:

1. **Say a few sentences with gaps.** Each sentence should produce one start/end pair and one `utt-…wav`. Listen: does each file begin cleanly at the first word (pre-roll working)?
2. **Cough, click your tongue, say "hmm".** Ideally nothing fires.
3. **Pause mid-sentence while thinking** ("Mare… kale… savare token joie che"). Does it split into several turns? Try `endSilenceMs` of 400, 600 and 900 and see which feels right.
4. **Turn on a fan or play a TV** in the background. Speech should still be detected and should still end.
5. **Compare with energy VAD:** swap `await this.vad.probability(chunk)` for `energyProbability(chunk)` (from `vad.ts`) and repeat test 4.

Write down what you observe for each. That's real material for the interview question "how did you choose your end-of-silence threshold?"

---

## Interview questions (with answers)

**1. What's the difference between VAD and end-of-turn detection? Why is end-of-turn harder?**
VAD answers "is there speech in this chunk?". End-of-turn answers "has the caller finished?", which needs a decision across time. Silence can mean "finished" or just "thinking", and VAD alone can't tell them apart.

**2. Why not use energy (RMS) for VAD?**
It measures loudness, not voice. Fans, traffic and TVs are loud too. In my test with added noise, energy VAD started a turn and never ended it, so the bot would never have replied.

**3. How does Silero VAD keep track of what happened before?**
It's a recurrent model: each call returns an updated state, which you feed back in with the next chunk. It also gets the last 64 samples of the previous chunk as context.

**4. With 50 concurrent calls, how many models and how many states?**
One loaded model (an ONNX session) shared by all calls, and 50 separate states, one per call. A shared state would mix the calls' audio history.

**5. Why two thresholds (0.5 to start, 0.35 to end)?**
Hysteresis: once speaking, a probability that wobbles just below 0.5 shouldn't break the turn. It prevents flickering between speech and silence.

**6. What does `minSpeechMs` prevent?**
Coughs, clicks, breaths and short noises starting a turn (and, later, interrupting the bot).

**7. How did you choose `endSilenceMs`? What happens at 300 ms? 1,500 ms?**
Started at 600 ms, tuned on recordings. At 300 ms the bot cuts off callers who pause to think, which is common with Indian callers giving names and dates. At 1,500 ms nobody is cut off, but every reply is 1.5 s late before any processing starts.

**8. Why keep a pre-roll buffer?**
`speech_start` fires only after `minSpeechMs` of speech, so the start of the first word has already passed. Prepending the last ~400 ms keeps the whole word for STT.

**9. Why process VAD frames through a promise queue?**
`probability()` is async, and the VAD state and turn detector must see chunks in order. Without a queue, overlapping calls would update state out of order.

**10. A caller says "ek minute" and talks to someone at home. What does your VAD do?**
VAD can't tell who is speaking, so it treats the side conversation as speech and keeps the turn open. Handling it needs the transcript (Lesson 4): the LLM recognises "ek minute" as "wait", and the bot stays quiet until it's addressed again.

### Output-based questions

- How many 512-sample chunks come from 5 frames of 320 samples? → **3** (1,600 samples = 3 × 512 + 64 left over)
- What does `Rechunker(512).push(new Int16Array(320))` return the first time? → **An empty array** (320 < 512, all kept as leftover)
- How many ms of audio is one Silero chunk at 16 kHz? → **32 ms**
- With 32 ms chunks and `endSilenceMs = 600`, how many quiet chunks end a turn? → **19** (19 × 32 = 608 ≥ 600; 18 × 32 = 576 isn't enough)
- Probabilities while speaking: 0.9, 0.45, 0.9. Does 0.45 count as silence? → **No.** Below 0.5, but not below `endThreshold` 0.35
- Silero takes 0.23 ms per 32 ms chunk. About what fraction of one CPU core does one call use? → **About 0.7%**

---

## Cheat sheet

| Fact | Value |
|---|---|
| VAD | Per chunk: "is this speech?" → probability 0–1 |
| End of turn | Across chunks: "has the caller finished?" |
| Energy VAD | RMS > threshold; measures loudness, fails with noise |
| Silero VAD | Small neural net, ONNX, runs in Node via `onnxruntime-node` |
| Silero input | 64 context + 512 new samples (16 kHz), floats −1..1, plus `state` and `sr` |
| Silero output | `output` (probability), `stateN` (memory for next chunk) |
| Model vs state | Load model once per server; one state per call |
| Speed | ~0.23 ms per 32 ms chunk (under 1% of one core) |
| Re-chunking | 320-sample frames → buffer → 512-sample chunks |
| Start | prob ≥ 0.5 for ≥ 200 ms (`minSpeechMs`) |
| End | prob < 0.35 for ≥ 600 ms (`endSilenceMs`) |
| Hysteresis | End threshold = start threshold − 0.15 |
| `endSilenceMs` | Main trade-off: cut-offs vs slowness; start 600 ms, tune on real calls |
| Pre-roll | Keep last ~400 ms; prepend on `speech_start` |
| Async safety | Promise queue: one frame at a time, in order |
| Hang-up mid-turn | Save the utterance on `close` |
| Debug habit | Save each utterance as a WAV and listen |

---

**Next: Lesson 4**, STT, LLM tool calling and TTS (guide section 6): sending each utterance to Sarvam STT, getting a reply from the LLM, and turning it into speech. You'll need your Sarvam and LLM API keys for it.
