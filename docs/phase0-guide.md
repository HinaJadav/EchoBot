# Voice Pipeline: Phase 0 Learning Guide (ClinicDesk AI v2)

This guide covers what you need before building the pipeline in v2: audio basics, WebSockets, VAD, streaming STT and TTS, LLM tool calling, barge-in and latency. Everything is in Node.js + TypeScript.

**Who learns what**
- **Hina (pipeline lead):** all sections. Go deep on 1, 2, 4, 7 and 8.
- **NK (backend lead):** sections 3 (WebSockets), 6 (LLM tool calling) and 8 (latency), and skim the rest.

**Rule for learning:** read a section for about 30 minutes, then build its exercise straight away. Use Claude Code to write code, but ask it to explain each line until you could rewrite it yourself.

---

## Phase 0 schedule

| When | Topics | Finish with |
|---|---|---|
| Sat 28 Nov, evening | 1. Audio basics, 2. μ-law | μ-law encode/decode + WAV writer, tested |
| Sun 29 Nov | 3. WebSockets, 4. Browser mic capture, 5. VAD | Browser mic → server → WAV file, with speech start/end printed |
| Mon 30 Nov | 6. STT / TTS / LLM APIs, 7. Barge-in and states, 8. Latency | **Echo bot:** you speak, it transcribes, the LLM replies, TTS speaks back, with latency logged |

In parallel on Sat/Sun: Udyam registration, telephony KYC, API accounts (see the v2 spec).

---

## 1. Digital audio basics

Sound is air pressure changing over time. A microphone turns it into a voltage, and the computer **samples** that voltage many times a second.

| Term | Meaning | Our values |
|---|---|---|
| Sample rate | Samples per second (Hz) | Phone: **8,000 Hz**. STT usually wants **16,000 Hz**. Browser mic: usually 48,000 Hz |
| Bit depth | Bits per sample | **16-bit** signed integer (−32768 to 32767) |
| Channels | Mono or stereo | **Mono** (1 channel) |
| PCM | Raw samples, no compression | "PCM16 mono 16 kHz" is what most STT APIs want |
| Frame | A small slice of audio we process at once | **20 ms** |
| Endianness | Byte order of each 16-bit sample | **Little-endian** |

**Frame math (memorise this)**

| Format | Samples in 20 ms | Bytes in 20 ms |
|---|---|---|
| 8 kHz μ-law (phone) | 160 | 160 (1 byte per sample) |
| 8 kHz PCM16 | 160 | 320 |
| 16 kHz PCM16 | 320 | 640 |

Formula: `samples = sampleRate × ms / 1000`, and `bytes = samples × bytesPerSample`.

**PCM16 in Node**

```typescript
// A Buffer of PCM16 little-endian bytes → Int16Array of samples
function bufferToInt16(buf: Buffer): Int16Array {
  return new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2);
}

// Int16Array → Buffer (for sending or saving)
function int16ToBuffer(samples: Int16Array): Buffer {
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
}
```

`new Int16Array(buf.buffer, …)` needs an even `byteOffset`. If you get a "start offset should be a multiple of 2" error, copy first: `Buffer.from(buf)`.

**Resampling (changing sample rate)**

Phone audio is 8 kHz, but STT wants 16 kHz, and TTS may return 16/22/24 kHz that must go back to 8 kHz for the phone. Start with linear interpolation:

```typescript
function resampleLinear(input: Int16Array, fromRate: number, toRate: number): Int16Array {
  const ratio = fromRate / toRate;
  const outLength = Math.floor(input.length / ratio);
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = pos - i0;
    out[i] = Math.round(input[i0] * (1 - frac) + input[i1] * frac);
  }
  return out;
}
```

Linear interpolation is fine for speech prototypes. When going **down** (24 kHz → 8 kHz) it can add a slight harsh sound (aliasing). Later, switch to a proper resampler with a low-pass filter, or ask the TTS provider for 8 kHz output directly.

**Saving audio to a WAV file (to listen and debug)**

```typescript
import { writeFileSync } from "fs";

function writeWav(path: string, samples: Int16Array, sampleRate: number) {
  const dataSize = samples.length * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);            // fmt chunk size
  header.writeUInt16LE(1, 20);             // PCM
  header.writeUInt16LE(1, 22);             // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32);             // block align
  header.writeUInt16LE(16, 34);            // bits per sample
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  writeFileSync(path, Buffer.concat([header, int16ToBuffer(samples)]));
}
```

Debug habit: **save audio at every stage** (raw in, resampled, TTS out) and listen to it. Most pipeline bugs are audible.

---

## 2. μ-law (G.711), the phone audio format

Indian and global telephony streams commonly send **8 kHz μ-law**: each 16-bit sample is compressed into 1 byte, keeping quiet sounds detailed and loud sounds coarser, which suits speech.

```typescript
const BIAS = 0x84;
const CLIP = 32635;

export function mulawEncodeSample(sample: number): number {
  let sign = (sample >> 8) & 0x80;
  if (sign) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; exponent--, mask >>= 1) {}
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

export function mulawDecodeSample(byte: number): number {
  const u = ~byte & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = ((mantissa << 3) + BIAS) << exponent;
  sample -= BIAS;
  return sign ? -sample : sample;
}

export function mulawToPcm16(mulaw: Buffer): Int16Array {
  const out = new Int16Array(mulaw.length);
  for (let i = 0; i < mulaw.length; i++) out[i] = mulawDecodeSample(mulaw[i]);
  return out;
}

export function pcm16ToMulaw(pcm: Int16Array): Buffer {
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = mulawEncodeSample(pcm[i]);
  return out;
}
```

**Test:** encode then decode a sine wave and check the error is small (μ-law is lossy, so not exactly equal). Then decode a real μ-law file and save it as WAV to listen.

**Exercise 1 (Sat evening):** a `audio.ts` module with the functions above, plus unit tests:
- frame-size maths
- μ-law round trip (error under about 2% of full scale for mid-level samples)
- 8 kHz → 16 kHz → 8 kHz resample keeps length and sounds the same

---

## 3. WebSockets for real-time audio

HTTP is request → response. A **WebSocket** stays open in both directions, so audio can flow continuously. Telephony providers open one WebSocket per call to your server.

**Server with the `ws` library**

```typescript
import { WebSocketServer, WebSocket } from "ws";

const wss = new WebSocketServer({ port: 8080 });

wss.on("connection", (ws: WebSocket, req) => {
  console.log("call connected", req.url);

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      // raw audio bytes (our browser client)
      handleAudio(data as Buffer);
    } else {
      // JSON events (telephony providers)
      const msg = JSON.parse(data.toString());
      handleEvent(ws, msg);
    }
  });

  ws.on("close", () => console.log("call ended"));
});
```

**How telephony streams usually look**

Providers send JSON messages with base64-encoded audio. The exact event names differ by provider, so read your provider's "audio streaming" docs (Plivo, Exotel). A typical shape, based on Twilio Media Streams:

```typescript
function handleEvent(ws: WebSocket, msg: any) {
  switch (msg.event) {
    case "start":
      // call metadata: stream id, called number (the DID), caller number
      break;
    case "media": {
      const mulaw = Buffer.from(msg.media.payload, "base64"); // 8 kHz μ-law
      const pcm8k = mulawToPcm16(mulaw);
      const pcm16k = resampleLinear(pcm8k, 8000, 16000);
      pipeline.pushAudio(pcm16k);
      break;
    }
    case "stop":
      // call ended
      break;
  }
}

// Sending audio back = base64 μ-law in a JSON message
function sendAudio(ws: WebSocket, pcm8k: Int16Array, streamId: string) {
  ws.send(JSON.stringify({
    event: "media",
    streamSid: streamId,
    media: { payload: pcm16ToMulaw(pcm8k).toString("base64") },
  }));
}

// Barge-in: tell the provider to drop audio it has buffered but not yet played
function clearAudio(ws: WebSocket, streamId: string) {
  ws.send(JSON.stringify({ event: "clear", streamSid: streamId }));
}
```

Key ideas:
- **Send audio in small chunks** (20–100 ms), not one big file, so playback starts fast and can be stopped.
- **The provider buffers what you send.** On barge-in you must send its "clear" event, or the caller keeps hearing old audio.
- **One WebSocket = one call session.** Keep all call state on a `CallSession` object.

---

## 4. Browser mic capture (for the "Talk now" demo and for testing without a phone)

Use `getUserMedia` for the mic and an **AudioWorklet** to get raw samples, then convert to 16 kHz PCM16 and send over WebSocket.

```html
<!-- index.html -->
<button id="start">Talk</button>
<script type="module">
  document.getElementById("start").onclick = async () => {
    const ws = new WebSocket("ws://localhost:8080/browser");
    ws.binaryType = "arraybuffer";

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    const ctx = new AudioContext(); // usually 48000 Hz
    await ctx.audioWorklet.addModule("mic-processor.js");
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "mic-processor", {
      processorOptions: { targetRate: 16000 },
    });
    node.port.onmessage = (e) => ws.send(e.data); // Int16 PCM chunks
    source.connect(node);
  };
</script>
```

```javascript
// mic-processor.js (runs on the audio thread)
class MicProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ratio = sampleRate / options.processorOptions.targetRate; // e.g. 48000/16000 = 3
    this.buffer = [];
  }
  process(inputs) {
    const input = inputs[0][0]; // Float32 samples, -1..1, mono
    if (!input) return true;
    for (let i = 0; i < input.length; i += this.ratio) {
      const s = Math.max(-1, Math.min(1, input[Math.floor(i)]));
      this.buffer.push(s < 0 ? s * 0x8000 : s * 0x7fff);
    }
    if (this.buffer.length >= 320) { // 20 ms at 16 kHz
      this.port.postMessage(new Int16Array(this.buffer.splice(0, 320)).buffer);
    }
    return true;
  }
}
registerProcessor("mic-processor", MicProcessor);
```

`echoCancellation: true` matters: without it the agent hears its own voice from the speakers and barges in on itself.

**Exercise 2 (Sun):** browser mic → WebSocket → server saves `out.wav` at 16 kHz. Listen to it: it should sound like you, not chipmunk-fast or slow (if it does, a sample rate is wrong).

---

## 5. VAD and end-of-turn detection

**VAD (voice activity detection)** answers "is someone speaking in this frame?". **End of turn** answers "has the caller finished their sentence?". The second is harder and matters most for natural conversation.

**Step 1: energy VAD (understand the idea)**

```typescript
function rms(frame: Int16Array): number {
  let sum = 0;
  for (const s of frame) sum += s * s;
  return Math.sqrt(sum / frame.length);
}
const isSpeech = (frame: Int16Array) => rms(frame) > 500; // tune per mic and noise
```

It works in a quiet room, fails with fans, traffic and TV. That's why real systems use a model.

**Step 2: Silero VAD (what we ship)**

Silero VAD is a small neural model (ONNX) that outputs a speech probability per chunk. Run it in Node with `onnxruntime-node`.

```typescript
import * as ort from "onnxruntime-node";

// Check the model version's input names and chunk size in the Silero README.
// Silero v5 at 16 kHz takes chunks of 512 samples (32 ms).
export class SileroVad {
  private session!: ort.InferenceSession;
  private state = new ort.Tensor("float32", new Float32Array(2 * 1 * 128), [2, 1, 128]);
  private sr = new ort.Tensor("int64", BigInt64Array.from([16000n]), []);

  async load(path = "silero_vad.onnx") {
    this.session = await ort.InferenceSession.create(path);
  }

  async probability(chunk: Int16Array): Promise<number> {
    const float = Float32Array.from(chunk, (s) => s / 32768);
    const input = new ort.Tensor("float32", float, [1, float.length]);
    const out = await this.session.run({ input, state: this.state, sr: this.sr });
    this.state = out.stateN as ort.Tensor;
    return (out.output.data as Float32Array)[0];
  }
}
```

**Step 3: our end-of-turn rules**

```typescript
type VadEvent = "speech_start" | "speech_end";

class TurnDetector {
  private speaking = false;
  private silenceMs = 0;
  private speechMs = 0;
  constructor(private endSilenceMs = 600, private minSpeechMs = 200) {}

  // call for every chunk with its duration and speech probability
  update(prob: number, chunkMs: number): VadEvent | null {
    if (prob > 0.5) {
      this.speechMs += chunkMs;
      this.silenceMs = 0;
      if (!this.speaking && this.speechMs >= this.minSpeechMs) {
        this.speaking = true;
        return "speech_start";
      }
    } else {
      this.silenceMs += chunkMs;
      if (this.speaking && this.silenceMs >= this.endSilenceMs) {
        this.speaking = false;
        this.speechMs = 0;
        return "speech_end";
      }
      if (!this.speaking) this.speechMs = 0;
    }
    return null;
  }
}
```

- `minSpeechMs` stops coughs and clicks counting as speech.
- `endSilenceMs` is the main trade-off: too short and you cut people off mid-sentence; too long and the agent feels slow. Start at 600 ms and tune from real calls. Indian callers often pause mid-sentence while thinking, so test this carefully.
- Improvement later: end the turn sooner when the STT transcript looks complete ("Kale savare token joie che."), and wait longer when it doesn't ("Mare… ").

**Exercise 3 (Sun):** print `speech_start` / `speech_end` with timestamps while you talk into the browser. Try with a fan on and a TV in the background.

---

## 6. Streaming STT, LLM tool calling, streaming TTS

Keep each provider behind an interface (from the v2 spec), so you can swap Sarvam ↔ Google:

```typescript
interface SttStream {
  write(pcm16k: Int16Array): void;
  onPartial(cb: (text: string) => void): void;
  onFinal(cb: (text: string) => void): void;
  close(): void;
}
interface SpeechToText { start(lang: "gu-IN" | "hi-IN" | "en-IN" | "auto"): SttStream; }

interface TextToSpeech {
  speak(text: string, voice: string): AsyncIterable<Int16Array>; // audio chunks
  cancel(): void;
}

type LlmEvent =
  | { type: "token"; text: string }
  | { type: "tool_call"; id: string; name: string; args: any }
  | { type: "done" };
interface LanguageModel {
  stream(messages: any[], tools: any[]): AsyncIterable<LlmEvent>;
}
```

Read the actual API docs for Sarvam (docs.sarvam.ai) and your chosen LLM, and write one adapter file per provider that implements these interfaces.

**STT: partial vs final**
- **Partial** transcripts arrive while the caller is still speaking and may change.
- **Final** transcripts are settled. Act on finals; use partials only to detect barge-in early or to start thinking.
- Open the STT stream when speech starts, not when it ends, so the final arrives almost instantly after the caller stops.

**LLM tool calling: the loop**

```typescript
async function runTurn(history: any[], tools: any[], llm: LanguageModel, say: (s: string) => void) {
  while (true) {
    let text = "";
    const toolCalls: { id: string; name: string; args: any }[] = [];

    for await (const ev of llm.stream(history, tools)) {
      if (ev.type === "token") {
        text += ev.text;
        flushSentences(text, say); // send complete sentences to TTS immediately
      }
      if (ev.type === "tool_call") toolCalls.push(ev);
    }
    history.push({ role: "assistant", content: text, toolCalls });

    if (toolCalls.length === 0) return;            // normal reply: turn finished
    for (const call of toolCalls) {                 // run tools, feed results back
      const result = await callBackendTool(call.name, call.args); // e.g. bookToken
      history.push({ role: "tool", toolCallId: call.id, content: JSON.stringify(result) });
    }
    // loop again so the LLM can speak about the tool result
  }
}
```

The model never writes to the database. It asks for a tool, **your code** runs it with validation, and the model only phrases the result.

**Sentence chunking into TTS**

```typescript
let spoken = 0;
function flushSentences(fullText: string, say: (s: string) => void) {
  const pending = fullText.slice(spoken);
  const match = pending.match(/^[\s\S]*?[.!?।]\s/); // '।' = Hindi/Gujarati full stop
  if (match) {
    say(match[0].trim());
    spoken += match[0].length;
  }
}
```

Speaking the first sentence while the LLM writes the second is one of the biggest latency wins.

**Exercise 4 (Mon morning):**
- STT: send a recorded Gujarati WAV, print partials and finals. Repeat for Hindi and English.
- TTS: speak "Tamaro token 14 che, 11:15 vage aavjo" with 2–3 voices, save WAVs, and pick the most natural one.
- LLM: a console chat with one fake tool `getClinicInfo()`; confirm the model calls it for "What are the timings?".

---

## 7. The conversation loop: states and barge-in

```
greeting → listening → thinking → speaking → listening …
                 ↘ on_hold        ↘ transferring → ended
```

```typescript
type State = "greeting" | "listening" | "thinking" | "speaking" | "on_hold" | "transferring" | "ended";

class CallSession {
  state: State = "greeting";
  private abort?: AbortController; // cancels the current LLM + TTS reply

  onSpeechStart() {
    if (this.state === "speaking" || this.state === "thinking") {
      this.bargeIn();
    }
  }

  bargeIn() {
    this.abort?.abort();        // stop LLM streaming and TTS generation
    this.telephony.clear();     // drop audio already buffered at the provider
    this.state = "listening";
  }

  async onFinalTranscript(text: string) {
    this.state = "thinking";
    this.abort = new AbortController();
    // run the LLM turn with this.abort.signal; set state to "speaking" when audio starts
  }
}
```

Barge-in rules:
- Require about **200 ms** of real speech before interrupting, so "hmm", coughs and background noise don't cut the agent off.
- Stop **three** things: LLM generation, TTS generation and provider playback (the clear event).
- Keep the cut-off reply out of the history, or mark it as interrupted, so the LLM doesn't think the caller heard all of it.

---

## 8. Measuring latency

What the caller feels is **end of their speech → first audio they hear**. Measure each step:

```typescript
const t = () => Number(process.hrtime.bigint() / 1_000_000n); // ms

const turn = { speechEnd: 0, sttFinal: 0, llmFirstToken: 0, ttsFirstAudio: 0, audioSent: 0 };
// set each field when the event happens, then log:
console.log({
  stt: turn.sttFinal - turn.speechEnd,
  llm: turn.llmFirstToken - turn.sttFinal,
  tts: turn.ttsFirstAudio - turn.llmFirstToken,
  total: turn.audioSent - turn.speechEnd,
});
```

Note that `speechEnd` is when VAD decides the caller stopped, which is already `endSilenceMs` after they actually stopped. Add it when you report the real total.

Store these numbers on every call record. In interviews, "median 1.1 s, p95 1.4 s, measured over 200 real calls" is far stronger than "it's fast".

**Exercise 5, the phase 0 milestone (Mon):** the **echo bot**. Browser mic → VAD → STT → LLM ("reply in one short sentence, in the user's language") → TTS → browser speaker, with barge-in and the latency log. When this works, phase 1 is mostly connecting the telephony WebSocket and the real tools.

---

## Resources

- [MDN: Web Audio API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API) and [AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet)
- [ws: Node.js WebSocket library](https://github.com/websockets/ws)
- [μ-law algorithm (Wikipedia)](https://en.wikipedia.org/wiki/%CE%9C-law_algorithm)
- [Silero VAD](https://github.com/snakers4/silero-vad) and [ONNX Runtime for Node.js](https://onnxruntime.ai/docs/get-started/with-javascript/node.html)
- [Twilio Media Streams WebSocket messages](https://www.twilio.com/docs/voice/media-streams/websocket-messages): the clearest reference for how telephony audio streams work, even though you will use Plivo or Exotel
- Plivo and Exotel docs: "Audio Streaming" pages, for the exact event names you will use
- [Sarvam AI docs](https://docs.sarvam.ai): streaming STT and TTS
- [Build a voice agent without Pipecat or LiveKit (AssemblyAI)](https://www.assemblyai.com/blog/build-voice-agent-without-pipecat-livekit): a framework-free loop, close to our design
- Read framework source code to learn how experts solved the same problems: [Pipecat](https://github.com/pipecat-ai/pipecat) and [LiveKit agents-js](https://github.com/livekit/agents-js). Look for their VAD, turn detection and interruption handling.

---

## Interview questions (practise answering these)

1. Walk me through what happens from the moment a caller stops speaking to the moment they hear a reply. Where does the time go?
2. Why do telephony streams use 8 kHz μ-law? What do you lose, and why is it acceptable for speech?
3. How many bytes is 20 ms of 16 kHz PCM16 mono? (Answer: 640.)
4. What is the difference between VAD and end-of-turn detection? Why is end-of-turn harder?
5. How did you choose your end-of-silence threshold? What happens if it is 300 ms? 1,500 ms?
6. How does your barge-in work? What three things must stop, and why is the provider's "clear" event needed?
7. How do you stop the agent from interrupting itself when it hears its own voice?
8. Why stream LLM tokens into TTS by sentence instead of waiting for the full reply?
9. What is the difference between partial and final STT transcripts? When do you use each?
10. How do you make sure the LLM can never double-book a token? (Tools + database transaction + row lock + unique constraint.)
11. A caller says "ek minute" and talks to someone at home. What does your agent do?
12. Your p95 latency jumped from 1.4 s to 2.5 s. How do you find the cause? (Per-step logs.)
13. Why did you build your own loop instead of using LiveKit or Pipecat? What would make you switch?
14. How do you handle a provider (STT/TTS/LLM) failing mid-call?
15. **Output question:** an 8 kHz audio file is played at 16 kHz. What does it sound like? (Twice as fast and high-pitched, like a chipmunk.)

---

## Cheat sheet

| Fact | Value |
|---|---|
| Phone audio | 8 kHz, μ-law, mono, 1 byte/sample |
| STT input | 16 kHz PCM16 mono little-endian |
| Frame | 20 ms → 160 samples at 8 kHz, 320 samples at 16 kHz |
| Bytes per 20 ms | μ-law 8k: 160 · PCM16 8k: 320 · PCM16 16k: 640 |
| PCM16 range | −32768 to 32767; float = sample / 32768 |
| Silero VAD (v5, 16 kHz) | 512-sample chunks (32 ms); prob > 0.5 = speech |
| End of turn | Start at 600 ms silence; tune per language |
| Barge-in | ≥ 200 ms real speech → abort LLM + abort TTS + provider "clear" |
| Latency target | Median ≤ 1.2 s, p95 ≤ 1.5 s (end of speech → first audio) |
| Biggest latency wins | Streaming STT, sentence-chunked streaming TTS, small fast LLM, Mumbai hosting, cached fixed phrases |
| Debug habit | Save WAV at every stage and listen |
| Wrong pitch or speed | A sample rate mismatch somewhere |
| Silence where audio should be | Wrong encoding (PCM sent as μ-law or the reverse) or wrong endianness |
| Agent cuts itself off | Echo: enable echo cancellation; ignore VAD while speaking unless speech is sustained |
