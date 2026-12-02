# Lesson 5: The Conversation Loop, Barge-In and Latency (the Echo Bot)

**Covers:** Phase 0 guide sections 7 and 8, the **Phase 0 milestone**
**Builds on:** everything: audio (1), WebSockets and mic (2), VAD (3), STT/LLM/TTS (4)
**By the end you have:** a live voice bot in the browser. You speak, it understands, looks up clinic info with a tool, and speaks back, in Gujarati, Hindi or English. You can interrupt it, and every turn logs where the time went.
**Project:** `lesson5-echo-bot.zip`

---

## Part 1: What we're building

```
 BROWSER                                    SERVER (one CallSession per call)
 ───────                                    ─────────────────────────────────
 🎤 mic-processor ── 20 ms PCM16 ──────────► VAD (Silero) ── speech_start ─► open STT stream
                                              │                               │ audio while speaking
                                              └─ speech_end ─► flush ─► final transcript
                                                                                │
                                                                     LLM (stream + tool)
                                                                                │ sentence by sentence
 🔊 player-processor ◄─ PCM16 chunks ──────── TTS stream ◄───────────────────────┘
        │ "drained"  ──► playback_done
        ◄──────────────── "clear" (barge-in)
```

| File | Role |
|---|---|
| `session.ts` | **The conversation loop** (this lesson's core) |
| `streaming.ts` | Streaming STT and TTS over WebSockets |
| `public/player-processor.js` | Plays the bot's voice; can be cleared instantly |
| everything else | From Lessons 1–4, unchanged |

---

## Part 2: Conversation states

A call is always in one of three states:

```
                 speech_end + transcript
   ┌───────────┐ ───────────────────────► ┌───────────┐  first TTS audio  ┌───────────┐
   │ LISTENING │                           │ THINKING  │ ────────────────► │ SPEAKING  │
   └───────────┘ ◄─────────────────────── └───────────┘                   └───────────┘
        ▲            caller speaks (barge-in)                                   │
        │◄──────────────────────────────────────────────────────────────────────┤
        │              caller speaks (barge-in), or playback finished           │
```

| State | Meaning | If the caller starts speaking |
|---|---|---|
| `listening` | Waiting for the caller | Normal: start a new turn |
| `thinking` | STT final received; LLM working, no audio yet | **Barge-in**: they added something, so drop this reply |
| `speaking` | Bot audio is playing | **Barge-in**: stop talking and listen |

Why states matter: **the same event means different things in different states**. "Caller started speaking" is normal while listening, but an interruption while speaking. The guide also lists `greeting`, `on_hold`, `transferring` and `ended`; those come in Phase 1 with the phone.

**When does `speaking` end?** Not when TTS finishes generating; the audio is still queued in the browser. The browser's player tells the server `playback_done` when its queue is empty. (There's also a timer as a safety net, in case that message gets lost.)

---

## Part 3: Streaming STT

### Why

In Lesson 4, STT started only after the caller stopped: upload the whole utterance, wait for processing. With streaming, audio goes to STT **while the caller is speaking**, so the transcript is nearly finished when they stop:

```
BATCH (Lesson 4):   [── caller speaks ──][silence][upload + transcribe ████]→ text
STREAMING:          [── caller speaks ──][silence][█]→ text
                     └ audio already sent ┘         └ only the last bit left
```

### The protocol

From Sarvam's docs:
- Connect to `wss://api.sarvam.ai/speech-to-text/ws` with your key in the **`Api-Subscription-Key` header**. Settings go in the URL: `model=saaras:v4`, `language-code`, `sample_rate=16000`, `input_audio_codec=pcm_s16le` (raw PCM16, as we have), `flush_signal=true`.
- Send audio as JSON: `{"audio": {"data": "<base64>", "sample_rate": "16000", "encoding": "audio/wav"}}`.
- Send `{"type": "flush"}` to force the final transcript.
- Receive `{"type": "data", "data": {"transcript": …, "language_code": …}}`, or `{"type": "error", …}`.

### When to open and close

```typescript
private onSpeechStart() {
  if (this.state === "speaking" || this.state === "thinking") this.bargeIn();
  this.utterance = [...this.preroll];
  this.stt = new SttStream(KEY, "unknown");          // open now, so it's ready when they stop
  for (const f of this.preroll) this.stt.write(f);   // include the 400 ms before speech_start
}
```

- **Open at `speech_start`**, not at `speech_end`. Connecting takes time (network round trips); doing it while the caller talks hides that time.
- **Send the pre-roll first** (Lesson 3), so the first word isn't lost.
- **Audio sent before the connection opens is queued** in `SttStream` and sent on `open`.
- **At `speech_end`: flush, wait for the final transcript, close.**

### Never let one failure kill the turn

```typescript
try {
  ({ text, lang } = await stt!.finish());              // streaming: fast
} catch (e: any) {
  this.log(`streaming STT failed (${e.message}); using REST`);
  ({ text, lang } = await this.restStt.transcribe(audio, "unknown")); // batch: slower but reliable
}
```

Because we also keep the utterance audio (`this.utterance`), any streaming problem (connection refused, server closed it, no answer in 2 s) falls back to the Lesson 4 REST call. The caller just gets a slightly slower reply instead of silence. I tested this by pointing the stream at a broken address: the bot logged the failure and answered via REST without a pause.

This answers interview question 14, "How do you handle a provider failing mid-call?": **detect fast, fall back to a slower path, and log it.**

---

## Part 4: Streaming TTS

### Why

In Lesson 4 each sentence was a separate REST request returning a whole audio file. Streaming TTS keeps **one connection per reply**: you send sentences as the LLM writes them, and audio comes back in small chunks that you forward to the caller immediately.

### The protocol

From Sarvam's docs:
- Connect to `wss://api.sarvam.ai/text-to-speech/ws?model=bulbul:v3&send_completion_event=true`, with the `Api-Subscription-Key` header.
- **First message: config.**
  ```json
  { "type": "config", "data": { "language_code": "gu-IN", "speaker": "priya",
    "speech_sample_rate": 16000, "output_audio_codec": "linear16", "min_buffer_size": 30 } }
  ```
- Then for each sentence: `{"type": "text", "data": {"text": "…"}}` followed by `{"type": "flush"}`.
- Receive `{"type": "audio", "data": {"audio": "<base64>", …}}` chunks, and `{"type": "event", "data": {"event_type": "final"}}` when a flush is complete.

Choices explained:
- **`linear16`** = raw PCM16 little-endian. No WAV header to strip and no decoding: the bytes go almost straight to the browser.
- **`speech_sample_rate: 16000`** to match our browser pipeline. For phone calls in Phase 1, use **8000** and `mulaw`, which Sarvam can produce directly, so no conversion at all.
- **`min_buffer_size: 30`** is the smallest allowed. Sarvam waits for this many characters before speaking, so a small value means sentence 1 starts sooner.
- **Flush after every sentence:** otherwise a short sentence could sit in the buffer waiting for more text.
- **The default output is MP3 at 22,050 Hz.** Forgetting the config fields would give you MP3 bytes played as PCM, which sounds like loud noise (Lesson 1).

### Two details that bite

**1. Half a sample at a chunk edge.** Each PCM16 sample is 2 bytes. Nothing promises that a network chunk ends on an even byte. If one chunk ends with half a sample, treating each chunk separately shifts every following sample by one byte, and you get static. `TtsStream` keeps the odd byte and glues it onto the next chunk:

```typescript
private handleAudio(bytes: Buffer) {
  if (this.leftover) { bytes = Buffer.concat([this.leftover, bytes]); this.leftover = null; }
  if (bytes.length % 2) { this.leftover = bytes.subarray(bytes.length - 1); bytes = bytes.subarray(0, bytes.length - 1); }
  if (!bytes.length) return;
  const copy = new Uint8Array(bytes);  // aligned copy (Lesson 1)
  this.onAudio(new Int16Array(copy.buffer, 0, copy.length >> 1));
}
```

The mock server deliberately splits audio at an odd byte (8,001) to test this.

**2. Pre-connect.** The TTS connection is opened at the start of the reply, **in parallel with the LLM**, not when the first sentence is ready. By the time sentence 1 exists, the connection is already open.

---

## Part 5: Playing audio in the browser

The server sends the bot's voice to the browser as binary WebSocket messages (16 kHz PCM16 chunks). `player-processor.js` is an AudioWorklet, like the mic processor from Lesson 2, but in reverse: it **produces** samples.

```javascript
class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];                 // Int16Array chunks waiting to play
    this.pos = 0;                    // read position inside queue[0]
    this.step = 16000 / sampleRate;  // 48 kHz output: advance 1/3 of an input sample each time
    this.playing = false;
    this.port.onmessage = (e) => {
      if (e.data === "clear") { this.queue = []; this.pos = 0; return; } // barge-in: silence now
      this.queue.push(new Int16Array(e.data));
    };
  }

  process(inputs, outputs) {
    const out = outputs[0][0];
    for (let i = 0; i < out.length; i++) {
      const cur = this.queue[0];
      if (!cur) { out[i] = 0; continue; }              // nothing to play: silence
      const i0 = Math.floor(this.pos);
      const next = i0 + 1 < cur.length ? cur[i0 + 1] : (this.queue[1]?.[0] ?? cur[i0]);
      const frac = this.pos - i0;
      out[i] = (cur[i0] * (1 - frac) + next * frac) / 32768; // linear upsampling, to float
      this.pos += this.step;
      if (this.pos >= cur.length) { this.pos -= cur.length; this.queue.shift(); }
    }
    const hasAudio = this.queue.length > 0;
    if (this.playing && !hasAudio) this.port.postMessage("drained");  // finished playing
    this.playing = hasAudio;
    return true;
  }
}
```

- `outputs[0][0]` is the 128-sample buffer the browser will play next. We fill it; leaving zeros means silence.
- 16 kHz → 48 kHz is **upsampling**, so linear interpolation is fine (Lesson 1, Part 11). It peeks into the next chunk at chunk edges so there's no click between chunks.
- **`clear`** empties the queue instantly. This is the browser's version of the telephony provider's `clear` event (Lesson 2, Part 6).
- **`drained`** → the page sends `{"type":"playback_done"}` → the server knows the caller heard everything.

Tested in a simulation: 1 s of 16 kHz audio played as exactly 1.000 s at 48 kHz, still 440 Hz; `drained` fired at the end; after `clear`, the very next block was pure silence.

---

## Part 6: Barge-in

Barge-in = the caller talks while the bot is talking (or about to). A natural conversation **must** allow it: callers say "haan haan, samjhi gayi" or "nahi, kal nahi, parso" mid-reply.

### The three things that must stop

```typescript
private bargeIn() {
  this.abort?.abort();                    // 1. stop the LLM request (fetch is cancelled)
  this.tts?.cancel();                     // 2. stop TTS generation (connection closed)
  this.sendJson({ type: "clear" });       // 3. drop audio already buffered in the browser
  …
  this.state = "listening";
}
```

Miss any one and the caller keeps hearing the bot:
1. **The LLM** would keep writing sentences, and…
2. **TTS** would keep turning them into audio, and…
3. **The player** already holds seconds of audio, because TTS runs faster than real time. Without `clear`, it plays on even after 1 and 2 stop.

**`AbortController`** is the standard way to cancel async work in JS. `abort.signal` was passed to `fetch` in the LLM adapter (Lesson 4), so `abort()` cancels the HTTP request, and the `for await` loop in `runTurn` throws, which ends the turn.

### Fix the history

The LLM's history must reflect what the caller **actually heard**, or the next reply will assume they heard everything:

```typescript
const heard = this.spoken.join(" ");     // sentences sent to TTS so far
if (last.role === "user") {
  this.history.push({ role: "assistant", content: heard ? `${heard} [interrupted by caller]` : "[interrupted before replying]" });
} else if (last.role === "assistant" && last.content) {
  last.content += " [interrupted by caller]";
}
```

This is an approximation: some of the last sentence may not have played. It's good enough for the model to know it was cut off. A finer version tracks how much audio actually played.

### Avoiding false barge-ins

- **`minSpeechMs` = 200 ms** (Lesson 3): a cough or "hmm" doesn't interrupt.
- **Echo cancellation** (Lesson 2): without it, the bot hears its own voice from your speakers and interrupts itself. **Use headphones for your first tests**, then try speakers.
- **Later:** require more sustained speech (say 300–400 ms) while `speaking` than while `listening`, or check the STT partial text for real words before interrupting.

### What happened in the test

```
speech_start (state: speaking)
BARGE-IN: stopping LLM, TTS and playback
→ browser received {"type":"clear"}
speech_end … caller (gu-IN): … → new reply as normal
```

---

## Part 7: Measuring latency

### What the caller feels

The caller's experience is **"I stopped talking" → "I hear the bot"**. Every turn logs the pieces:

```typescript
const r = {
  stt:           t.sttFinal - t.speechEnd,       // flush → final transcript
  llm:           t.llmFirstToken - t.sttFinal,   // request → first token (or tool call)
  firstSentence: t.firstSentence - t.llmFirstToken, // includes the tool round trip
  tts:           t.ttsFirstAudio - t.firstSentence, // sentence sent → first audio chunk
  total:         t.ttsFirstAudio - t.speechEnd,
  realTotal:     t.ttsFirstAudio - t.speechEnd + END_SILENCE_MS, // + the silence VAD waited for
};
```

**`realTotal` adds `endSilenceMs`**: `speech_end` fires 600 ms *after* the caller really stopped, and they feel that wait too. Many demos quietly leave it out.

`performance.now()` is a high-resolution clock in milliseconds. Use it rather than `Date.now()` for measuring durations.

### Median and p95

At the end of each call the server prints:
```
call summary: 3 turns, median 1221 ms, p95 1243 ms (end of speech → first audio, incl. 600 ms silence)
```

- **Median:** the middle value; the "typical" turn.
- **p95:** 95% of turns are faster than this. It captures the bad turns, the ones that make a caller think the line dropped.

**Targets (from the guide):** median ≤ 1.2 s, p95 ≤ 1.5 s.

Average hides problems: nine 1-second turns plus one 6-second turn averages 1.5 s, which looks fine, but that one caller hung up. p95 shows it.

### Where the time goes, and what you can do

| Step | Typical lever |
|---|---|
| End-of-turn wait (600 ms) | Tune `endSilenceMs`; later, end sooner when the transcript looks complete |
| STT | Streaming (done), server near Sarvam (Mumbai hosting) |
| LLM first token | Small fast model, thinking off (done), short system prompt, short history |
| Tool round trip | Fast backend; pre-fetch clinic info at call start so common questions need no tool |
| TTS first audio | Streaming + pre-connect (done), `min_buffer_size` 30 (done), try `bulbul:v4-flash` |
| Fixed phrases | Pre-record greetings and "one moment" as audio: zero TTS time |

### The mock numbers are not real

My test against the mock server gave about 1.2 s `realTotal`, but **the mock's delays are invented**. Your real numbers will differ. The point of the mock run is that every field is measured correctly.

---

## Part 8: Exercise 5: the echo bot

### 1. Run it without keys first

```bash
npm install
npm run mock           # terminal 1
npm run start:mock     # terminal 2
npm run test:caller    # terminal 3
```

`test-caller.ts` acts as a browser: it says one sentence and waits (full reply), then says another and talks over the bot (barge-in). You should see this in terminal 3:

```
  2.7s  {"type":"transcript", …}
  3.2s  {"type":"reply", …}
  3.3s  {"type":"latency", … }
  6.3s  (playback done)
 13.6s  {"type":"transcript", …}
 …
 15.2s  {"type":"clear"}          ← barge-in
 18.2s  {"type":"transcript", …}  ← the interrupting sentence gets its own reply
```

You can also open `http://localhost:8080` with the mock running and talk: you'll hear beeps instead of speech.

### 2. Run it for real

```bash
cp .env.example .env    # add SARVAM_API_KEY (and LLM settings)
npm start
```

Open `http://localhost:8080` in Chrome **with headphones**, click **Start call**, and try:

| Test | Expect |
|---|---|
| "What are the timings?" | Uses `getClinicInfo`, answers from its data |
| The same question in Gujarati, then Hindi | Answers in that language |
| Interrupt mid-reply: "nahi nahi, address kahe do" | Bot stops within a fraction of a second, then answers the new question |
| Cough while it's speaking | Bot keeps talking |
| Pause mid-sentence ("Mare… kale…") | Not cut off (or tune `END_SILENCE_MS`) |
| 10+ turns, then End call | Server prints median and p95 |

### 3. Record your numbers

For 20+ turns, write down median, p95 and which step is biggest. Then change **one** thing at a time and re-measure:
- `END_SILENCE_MS` 600 → 500
- `TTS_MODEL=bulbul:v4-flash` (needs a v4-flash voice name from Sarvam's voice list)
- a different `LLM_MODEL` / provider

This table (before → after, per change) is what turns "I built a voice bot" into "I measured and cut p95 from X to Y" in interviews.

### What I tested, and what I couldn't

Tested here with the mock server and a simulated caller streaming real speech at real speed:
- full turns
- the tool round trip
- barge-in during speaking
- correct history after interruption
- the REST fallback when streaming STT fails
- odd-byte TTS chunks
- the latency log and the median/p95 summary
- the playback worklet (in simulation)
- a TypeScript type-check

**Not tested:**
- **Real Sarvam streaming.** I built it from their documented protocol. If STT keeps falling back to REST, or TTS errors, the server log prints Sarvam's message; send it to me.
- **A real mic and speakers.** The page is your test.

---

## Phase 0 is complete when…

- [ ] You can hold a 10-turn conversation in Gujarati, Hindi and English
- [ ] Interrupting works, and coughs don't interrupt
- [ ] You have median and p95 from 20+ real turns, and know which step is biggest
- [ ] You can answer the guide's 15 interview questions from your own results

**Phase 1** is mostly swapping the ends:
- the browser mic and player become the **phone WebSocket** (μ-law 8 kHz in and out, provider `clear` event; Lessons 1–2 covered all of it)
- `getClinicInfo` becomes **real tools** (`bookToken`, …) backed by the database with transactions

---

## Interview questions (with answers)

**1. Walk me through what happens from the moment a caller stops speaking to the moment they hear a reply.**
VAD waits `endSilenceMs` of silence, then fires `speech_end`. The streaming STT, already fed during speech, is flushed and returns the final transcript. The LLM streams a reply, calling a tool if needed. Each complete sentence goes to a pre-connected TTS stream, whose first audio chunk is forwarded immediately. I log each step and report median and p95 of the total, including `endSilenceMs`.

**2. How does your barge-in work? What three things must stop?**
VAD detects ≥200 ms of real speech while the bot is thinking or speaking. I abort the LLM request, cancel TTS generation, and send `clear` so buffered audio is dropped. Then I mark the reply as interrupted in the history.

**3. Why is the `clear` event needed?**
TTS is faster than real time, so seconds of audio are already queued at the player or the telephony provider. Stopping generation doesn't stop that queue.

**4. Why open the STT stream at speech start instead of speech end?**
To overlap connection setup and transcription with the caller's speech. Only the last fraction is left to process when they stop.

**5. How do you handle a provider failing mid-call?**
Detect quickly (errors, unexpected close, a 2 s timeout), fall back (streaming STT → REST with the saved utterance), and log it. The caller gets a slower reply instead of silence.

**6. Why median and p95 rather than average?**
Average hides the occasional very slow turn. p95 shows the experience of the unlucky callers, who are the ones who hang up.

**7. Your p95 jumped from 1.4 s to 2.5 s. How do you find the cause?**
Look at the per-step fields for the slow turns: is it STT, LLM first token, tool calls, or TTS? Then check that provider's status, the region and the prompt or history length.

**8. How do you know when the bot has finished speaking?**
Not when TTS finishes generating. The player reports when its queue is empty (`playback_done`), with a timer based on the audio duration as a safety net.

**9. What should the LLM history contain after an interruption?**
Only what the caller heard (approximately), marked as interrupted, so the model doesn't assume they heard the rest.

**10. Why did you build your own loop instead of using LiveKit or Pipecat?**
To understand and control every step: VAD tuning for Indian speech patterns, Sarvam's Indian-language models, my own barge-in rules and latency logging. I'd consider a framework for things like WebRTC transport or scaling to many concurrent calls.

### Output-based questions

- `realTotal` is 1,300 ms with `END_SILENCE_MS = 600`. What's `total`? → **700 ms**
- 10 turns: nine at 1,000 ms, one at 6,000 ms. Average? Median? → **1,500 ms; 1,000 ms** (and p95 = 6,000 ms)
- The player's `step` when the AudioContext runs at 48 kHz? → **1/3**
- TTS chunk sizes 8,001, 21,999 and 18,000 bytes. How many samples reach the player? → **24,000** (48,000 bytes ÷ 2; the odd byte is carried into the next chunk)
- The bot is `speaking` and the caller coughs for 120 ms. What happens? → **Nothing:** below `minSpeechMs`, no `speech_start`, no barge-in

---

## Cheat sheet

| Fact | Value |
|---|---|
| States | listening → thinking → speaking → listening |
| Barge-in trigger | `speech_start` (≥ 200 ms speech) while thinking or speaking |
| Barge-in stops | LLM (`AbortController`), TTS (close stream), player (`clear`) |
| History after barge-in | What was spoken + "[interrupted by caller]" |
| Speaking ends | Browser `playback_done` (player queue empty) + timer safety net |
| Streaming STT | `wss://api.sarvam.ai/speech-to-text/ws`, header `Api-Subscription-Key`, `input_audio_codec=pcm_s16le`, `flush_signal=true` |
| STT audio message | `{"audio":{"data":b64,"sample_rate":"16000","encoding":"audio/wav"}}` |
| STT timing | Open at speech_start (+ pre-roll), flush at speech_end |
| STT fallback | REST with the saved utterance |
| Streaming TTS | `wss://api.sarvam.ai/text-to-speech/ws?model=bulbul:v3&send_completion_event=true` |
| TTS config | `linear16`, 16000 Hz (phone: `mulaw`, 8000), `min_buffer_size` 30 |
| TTS per sentence | `text` + `flush`; `final` event when done |
| TTS pitfall | Odd byte at a chunk edge: carry it over |
| Pre-connect | Open TTS when the reply starts, in parallel with the LLM |
| Player | Worklet queue, 16 k → 48 k linear, `clear`, `drained` |
| Latency fields | stt, llm, firstSentence, tts, total, realTotal (+ endSilenceMs) |
| Report | Median and p95 over many turns; targets ≤ 1.2 s / ≤ 1.5 s |
| Test first with | Headphones (echo), mock server (plumbing) |
