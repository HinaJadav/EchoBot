# Lesson 2: WebSockets and Browser Mic Capture

**Covers:** Phase 0 guide sections 3 and 4 (Sun 29 Nov)
**Builds on:** Lesson 1 (PCM16, sample rates, 20 ms frames, Int16Array, WAV)
**By the end you can:** explain how WebSockets carry live audio, capture your mic in the browser, and stream it to a Node server that saves `out.wav` (Exercise 2).

```bash
cd audio-lab
npm i ws
npm i -D @types/ws
```

---

## Part 1: Why HTTP isn't enough

You already know HTTP from your APIs:

```
browser:  "GET /transactions"   →
                                ←  server: "here's the JSON"
          (connection done)
```

HTTP is **request → response**. The client always speaks first, the server answers once, and the exchange is over.

A phone call doesn't work like that. Picture a patient calling the clinic bot:

1. **The bot speaks first.** The moment the call connects, the server must send "Namaste, ClinicDesk…" without waiting to be asked. In HTTP the server can never start; it can only answer.
2. **The caller's voice never stops arriving.** It comes in 20 ms pieces, so 50 pieces every second, for the whole call. That's not one request; it's a continuous stream.
3. **Both directions at once.** While the bot is still talking, the patient may say "Wait, wait…". The server must keep receiving the patient's audio *while* it is sending the bot's audio, so it can stop the bot (barge-in).

```
           ┌─────────── one open connection for the whole call ───────────┐
 caller →  │  audio  audio  audio  audio  audio  audio  …  (50 per second)  │ → server
 caller ←  │  "Namaste…"  audio  audio   (stop!)  audio …                   │ ← server
           └───────────────────────────────────────────────────────────────┘
```

HTTP can't do points 1 and 3 at all, and point 2 would mean 50 separate requests a second.

Sending 50 HTTP requests a second would be slow and wasteful: every request repeats headers, and the server still can't push anything on its own.

**Analogy:** HTTP is like sending letters. Each one needs an envelope and an address, and you only get a reply when you write. A **WebSocket** is like a phone call: you connect once, and then both sides talk whenever they want until someone hangs up.

---

## Part 2: How a WebSocket works

### Step 1: the handshake (it starts as HTTP)

The client sends a normal HTTP request asking to "upgrade":

```
GET /browser HTTP/1.1
Host: localhost:8080
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==
```

The server agrees:

```
HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
```

**101 Switching Protocols** means "from now on, this connection speaks WebSocket". The connection then **stays open**.

### Step 2: messages in both directions

After the handshake, either side can send **messages** at any time. Each message is one of two types:

| Type | Contains | We use it for |
|---|---|---|
| **Text** | A string (usually JSON) | Telephony events: `{"event":"media", …}` |
| **Binary** | Raw bytes | Our browser's PCM16 audio chunks |

### Step 3: closing

Either side sends a **close** message, or the network drops. Both sides get a `close` event, and that's where you clean up (save files, end the call record).

### URLs

WebSocket URLs use `ws://` (plain) and `wss://` (encrypted, like https). Use `wss://` in production; browsers block `ws://` from an https page.

---

## Part 3: A WebSocket server in Node with `ws`

```typescript
// echo-server.ts
import { WebSocketServer } from "ws";

const wss = new WebSocketServer({ port: 8080 });

wss.on("connection", (ws, req) => {        // runs once per new client
  console.log("client connected:", req.url);

  ws.on("message", (data, isBinary) => {    // runs for every message
    console.log(isBinary ? `binary, ${(data as Buffer).length} bytes` : `text: ${data}`);
    ws.send(data, { binary: isBinary });     // echo it back
  });

  ws.on("close", () => console.log("client left"));
  ws.on("error", (err) => console.error(err)); // always handle errors, or Node may crash
});
```

The four events to know:

| Event | When | Typical use |
|---|---|---|
| `connection` (on the server) | A new client connected | Create a session object |
| `message` | A message arrived | Handle audio or an event |
| `close` | The connection ended | Save, clean up, stop timers |
| `error` | Something went wrong | Log it |

Notes:
- `data` arrives as a Node **Buffer**. For text, call `data.toString()`.
- `isBinary` tells you which type it was.
- `req.url` is the path the client connected to (for example `/browser`). Use it to tell browser clients from phone calls.

### The browser side

The browser has WebSocket built in:

```javascript
const ws = new WebSocket("ws://localhost:8080/browser");
ws.binaryType = "arraybuffer";   // receive binary as ArrayBuffer (default is Blob, which is awkward)

ws.onopen    = () => ws.send("hello");                       // send only after open!
ws.onmessage = (e) => console.log("got", e.data);
ws.onclose   = () => console.log("closed");
```

**Common bug:** calling `ws.send()` before `onopen` fires throws *"Still in CONNECTING state"*. Always wait for `open`.

### Try it

Run `npx tsx echo-server.ts`, open any web page, open DevTools (F12) → Console, and paste the browser snippet. You'll see "hello" printed on the server and echoed back in the console.

---

## Part 4: Sending audio over a WebSocket

### Two ways audio travels

**1. Binary (our browser client).** Send each 20 ms PCM16 chunk as a binary message: 640 bytes, no extra wrapping. It is simple and efficient.

**2. JSON with base64 (telephony providers).** Providers send text messages like:

```json
{ "event": "media", "streamSid": "MZ123…", "media": { "payload": "/v7+/f39/Pz8…" } }
```

The `payload` is the audio bytes encoded as **base64**, which turns bytes into safe text characters.
- Why JSON? So audio messages and event messages (start, stop, clear) can share one format, with metadata attached.
- The cost: base64 makes data about **33% bigger**. 160 bytes of μ-law (20 ms) becomes 216 characters.

```typescript
const bytes = Buffer.from(msg.media.payload, "base64");   // text → bytes
const text  = bytes.toString("base64");                    // bytes → text
```

### Chunk size

Send small chunks, **20–100 ms**:
- small chunks reach the other side sooner, so playback starts faster;
- if the caller interrupts (barge-in), you have sent less that needs to be cancelled.

One big 5-second file would have to arrive completely before playing, and it couldn't be stopped.

### Backpressure (don't flood the pipe)

`ws.send()` doesn't wait for the data to leave your computer. If you send faster than the network can carry it, it piles up in memory. You can check how much is waiting:

```typescript
if (ws.bufferedAmount > 64_000) {
  // more than ~2 s of 16 kHz audio is queued: the network is slow, so pause or drop
}
```

For live mic audio you send at real-time speed (one chunk per 20 ms), so this rarely matters. It matters when you send **TTS audio**, which can be generated much faster than real time. More on that in the barge-in lesson.

---

## Part 5: One connection = one call session

Every call gets its own WebSocket, so keep **all of that call's state in one object**, created on `connection` and cleaned up on `close`:

```typescript
class CallSession {
  chunks: Buffer[] = [];
  state: "listening" | "thinking" | "speaking" = "listening";
  constructor(public ws: WebSocket, public id: number) {}

  onAudio(chunk: Buffer) { this.chunks.push(chunk); }
  onEnd() { /* save WAV, write call record, stop timers */ }
}

wss.on("connection", (ws) => {
  const session = new CallSession(ws, nextId++);
  ws.on("message", (data, isBinary) => { if (isBinary) session.onAudio(data as Buffer); });
  ws.on("close", () => session.onEnd());
});
```

Why this matters:
- Two calls at once must never mix audio or state. Global variables would mix them.
- When the call ends, everything for that call is in one place to save and clean up.
- In later lessons the VAD, STT stream, LLM history and timers all live on this object.

### Detecting dead connections (heartbeat)

If a phone network or Wi-Fi drops silently, `close` may not fire for a long time. The standard fix is to **ping** every client regularly and drop the ones that don't **pong** back:

```typescript
const alive = new WeakMap<WebSocket, boolean>();

wss.on("connection", (ws) => {
  alive.set(ws, true);
  ws.on("pong", () => alive.set(ws, true));   // browsers answer pings automatically
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!alive.get(ws)) { ws.terminate(); continue; } // no pong since last check: dead
    alive.set(ws, false);
    ws.ping();
  }
}, 30_000);
```

---

## Part 6: What telephony streams look like (preview of phase 1)

You'll use Plivo or Exotel, and their exact event names differ, so read their "audio streaming" docs. The general shape (this is how Twilio Media Streams does it) is:

| Direction | Event | Meaning |
|---|---|---|
| Provider → you | `start` | Call began: stream ID, caller number, called number |
| Provider → you | `media` | 20 ms of caller audio (base64 μ-law, 8 kHz) |
| Provider → you | `stop` | Call ended |
| You → provider | `media` | Audio for the caller to hear (base64 μ-law) |
| You → provider | `clear` | "Throw away audio I sent that hasn't played yet" (barge-in) |
| You → provider | `mark` | "Tell me when playback reaches this point" |

```typescript
function handleEvent(ws: WebSocket, msg: any) {
  switch (msg.event) {
    case "start": /* create the session, look up the clinic by called number */ break;
    case "media": {
      const mulaw = Buffer.from(msg.media.payload, "base64"); // 8 kHz μ-law
      const pcm8k = mulawToPcm16(mulaw);                      // Lesson 1
      const pcm16k = resampleLinear(pcm8k, 8000, 16000);       // Lesson 1
      // → VAD and STT
      break;
    }
    case "stop": /* end the session */ break;
  }
}
```

**Why `clear` exists:** you send TTS audio faster than it plays, so the provider **buffers** it. If the caller interrupts and you only stop sending, the provider keeps playing what it already has, and the caller hears the bot talk over them for several more seconds. `clear` empties that buffer.

Notice that everything from Lesson 1 shows up here: base64 → bytes → μ-law decode → resample. Phase 1 is mostly plugging this in where the browser client is today.

---

## Part 7: How the browser handles audio

To test without a phone, and for the "Talk now" demo, you capture audio in the browser. The Web Audio API works like **connecting boxes with cables**:

```
 🎤 microphone
      │  getUserMedia()  → a MediaStream
      ▼
 MediaStreamSource node        (turns the stream into samples)
      │
      ▼
 AudioWorklet node  ← our code: gets raw samples, converts, sends
      │
      ▼
 WebSocket → server
```

### Step 1: ask for the mic: `getUserMedia`

```javascript
const stream = await navigator.mediaDevices.getUserMedia({
  audio: {
    channelCount: 1,          // mono
    echoCancellation: true,   // remove our own speaker sound from the mic
    noiseSuppression: true,   // reduce fans and background noise
    autoGainControl: true,    // even out loud and quiet speech
  },
});
```

- The browser shows a permission popup. If the user says no, this throws `NotAllowedError`.
- **It only works on a secure page:** `https://…` or `http://localhost`. On a plain `http://192.168.x.x` address, `navigator.mediaDevices` is `undefined`. This catches everyone once.

**Why `echoCancellation` matters for a voice bot:** without it, the bot's voice comes out of your speakers, goes back into your mic, and the server hears it as the user speaking. The bot then "interrupts itself". Echo cancellation subtracts what the speakers are playing from the mic signal.

### Step 2: the AudioContext

```javascript
const ctx = new AudioContext();
console.log(ctx.sampleRate);   // usually 48000 (sometimes 44100)
```

The AudioContext is the "box" everything runs inside. It runs at the computer's sound-card rate, usually **48 kHz**, not the 16 kHz we need. So we downsample ourselves (Lesson 1, Part 11).

Chrome can also do it for you with `new AudioContext({ sampleRate: 16000 })`, but not every browser accepts a mic at a different rate, so our code handles any rate.

### Step 3: why an AudioWorklet?

We need the **raw samples**, and the browser offers them only in specific places:

| Option | Status |
|---|---|
| `MediaRecorder` | Gives compressed chunks (WebM/Opus), not raw PCM. Wrong format for us |
| `ScriptProcessorNode` | Old and **deprecated**. Runs on the main thread, so audio glitches whenever the page is busy |
| **`AudioWorklet`** | Current standard. Runs on a **separate audio thread**, so it never glitches because of page work ✓ |

### How a worklet runs

- The browser calls your `process()` method again and again, each time with **128 samples** (the "render quantum").
- At 48 kHz, 128 samples is only 2.67 ms, so `process()` runs about **375 times a second**.
- Samples arrive as **Float32 from −1 to 1** (Lesson 1, Part 10).
- `process()` must **return `true`** to keep running. Returning `false` (or nothing) lets the browser stop it.
- The worklet can't use the WebSocket directly. It sends data to the page through `this.port.postMessage()`, and the page sends it on.

128 samples at 48 kHz become about 43 samples at 16 kHz, so it takes about **7–8 calls** of `process()` to fill one 20 ms chunk of 320 samples.

---

## Part 8: The mic processor, line by line

```javascript
// public/mic-processor.js: runs on the audio thread
class MicProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ratio = sampleRate / options.processorOptions.targetRate; // 48000/16000 = 3
    this.pos = 0;                      // where the next output sample falls in the current block
    this.chunk = new Int16Array(320);  // 20 ms at 16 kHz
    this.n = 0;                        // how many samples are in `chunk` so far
  }

  process(inputs) {
    const input = inputs[0][0];        // first input, first channel (mono)
    if (!input) return true;           // no data yet; keep running

    while (this.pos < input.length) {
      // average the input samples this output sample covers (a simple low-pass filter)
      const start = Math.floor(this.pos);
      const end = Math.min(Math.floor(this.pos + this.ratio), input.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += input[i];
      const s = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));

      this.chunk[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;   // float → PCM16
      if (this.n === 320) {                                       // chunk full: send it
        this.port.postMessage(this.chunk.buffer, [this.chunk.buffer]);
        this.chunk = new Int16Array(320);
        this.n = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= input.length;          // carry the leftover position into the next block
    return true;                       // keep the processor alive
  }
}
registerProcessor("mic-processor", MicProcessor);
```

Walking through it:

- **`inputs[0][0]`**: the browser passes `inputs` as a **list inside a list**:
  ```
  inputs = [                       // one entry per input connected to this node
    [                              // inputs[0]: our only input (the mic source)
      Float32Array(128),           // inputs[0][0]: channel 0 (mono, or left if stereo)
      Float32Array(128),           // inputs[0][1]: channel 1 (right), only if stereo
    ],
  ]
  ```
  A worklet node *can* have several inputs, and each input can have several channels, so the browser always uses this shape. We connected one source (`source.connect(node)`) and want mono, so `inputs[0][0]` is the 128 samples we need. It can be `undefined` briefly (before the mic is connected, or after it stops), which is why the next line checks `if (!input) return true`.
- **`sampleRate`** is a global inside worklets: the AudioContext's rate (48000).
- **`this.ratio = 3`** means "take one output sample for every 3 input samples".
- **The averaging:** instead of keeping every 3rd sample and throwing the other two away, we average each group of 3. Averaging smooths out the fastest wiggles, which are exactly the high frequencies that would cause aliasing (Lesson 1, Part 11). It's a cheap low-pass filter.
- **`this.pos` carried across calls:** with 44.1 kHz the ratio is 2.75625, not a whole number. If we restarted at 0 on every 128-sample block, those fractions would be lost on each of the 375 calls a second, the output would drift and sound slightly wrong. Subtracting `input.length` at the end keeps the exact position going into the next block.
- **`postMessage(buffer, [buffer])`:** the second argument **transfers** the memory to the page instead of copying it. After transferring, the worklet can't use that buffer, which is why we create a new `Int16Array(320)` right after.

**Improvements over the original guide's version:** it restarted the position on each block (drift at 44.1 kHz) and picked every 3rd sample with no averaging (more aliasing). I tested this version by feeding it 2 seconds of a 440 Hz tone at both 48 kHz and 44.1 kHz. Both gave exactly 2.000 s of 16 kHz audio, still at 440 Hz, in 640-byte chunks.

---

## Part 9: Exercise 2: browser mic → server → WAV

Folder layout:

```
ex2/
  server.ts
  public/
    index.html
    mic-processor.js     (Part 8)
audio.ts                 (from Lesson 1, one folder up)
```

**Why the server also serves the page:** `audioWorklet.addModule()` refuses to load from `file://`. The page has to come from a web server, and the mic only works on `localhost` or https. Serving the page and the WebSocket from the same Node server on the same port solves both.

### `server.ts`

```typescript
import http from "http";
import { readFileSync } from "fs";
import { join } from "path";
import { WebSocketServer, WebSocket } from "ws";
import { writeWav } from "../audio";

const PORT = 8080;
const SAMPLE_RATE = 16000;

// 1. A tiny HTTP server for index.html and mic-processor.js
const files: Record<string, string> = {
  "/": "index.html",
  "/index.html": "index.html",
  "/mic-processor.js": "mic-processor.js",
};
const server = http.createServer((req, res) => {
  const name = files[req.url ?? ""];
  if (!name) { res.writeHead(404); res.end("not found"); return; }
  const type = name.endsWith(".js") ? "text/javascript" : "text/html";
  res.writeHead(200, { "Content-Type": type });
  res.end(readFileSync(join(__dirname, "public", name)));
});

// 2. The WebSocket server shares the same HTTP server (same port)
const wss = new WebSocketServer({ server });

// 3. One connection = one session
class AudioSession {
  chunks: Buffer[] = [];
  bytes = 0;
  started = Date.now();

  constructor(private ws: WebSocket, private id: number) {}

  onAudio(chunk: Buffer) {
    this.chunks.push(chunk);
    this.bytes += chunk.length;
    if (this.chunks.length % 50 === 0) {               // every 50 chunks = 1 second
      console.log(`[${this.id}] ${this.chunks.length} chunks, ${(this.bytes / 32000).toFixed(1)} s of audio`);
    }
  }

  onEnd() {
    const all = Buffer.concat(this.chunks);
    const copy = new Uint8Array(all);                  // aligned copy (Lesson 1, Part 9)
    const samples = new Int16Array(copy.buffer, 0, copy.length >> 1);
    const file = `out-${this.id}.wav`;
    writeWav(file, samples, SAMPLE_RATE);
    const audioSec = samples.length / SAMPLE_RATE;
    const wallSec = (Date.now() - this.started) / 1000;
    console.log(`[${this.id}] saved ${file}: ${audioSec.toFixed(2)} s of audio in ${wallSec.toFixed(2)} s of real time`);
  }
}

let nextId = 1;
wss.on("connection", (ws, req) => {
  const session = new AudioSession(ws, nextId++);
  console.log("connected", req.url);

  ws.on("message", (data, isBinary) => {
    if (isBinary) session.onAudio(data as Buffer);
    else console.log("text message:", data.toString());
  });
  ws.on("close", () => session.onEnd());
  ws.on("error", (err) => console.error("ws error", err));
});

server.listen(PORT, () => console.log(`open http://localhost:${PORT}`));
```

The last log line is a **built-in check**: audio seconds should be about equal to real-time seconds. If you talked for 10 s and the file holds 30 s (or 3 s), a sample rate is wrong somewhere.

### `public/index.html`

```html
<!doctype html>
<html>
<body>
  <button id="start">Start talking</button>
  <button id="stop" disabled>Stop</button>
  <p id="status">Idle</p>

  <script type="module">
    let ws, ctx, stream;
    const status = (t) => (document.getElementById("status").textContent = t);

    document.getElementById("start").onclick = async () => {
      // 1. Open the WebSocket and wait until it is connected
      ws = new WebSocket(`ws://${location.host}/browser`);
      ws.binaryType = "arraybuffer";
      await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });

      // 2. Ask for the microphone
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });

      // 3. Build the audio graph: mic → worklet
      ctx = new AudioContext();                       // usually 48000 Hz
      await ctx.audioWorklet.addModule("mic-processor.js");
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "mic-processor", {
        processorOptions: { targetRate: 16000 },
      });

      // 4. Every 20 ms chunk from the worklet goes straight to the server
      node.port.onmessage = (e) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(e.data);
      };
      source.connect(node);

      status(`Recording (mic at ${ctx.sampleRate} Hz → sending 16000 Hz)`);
      document.getElementById("start").disabled = true;
      document.getElementById("stop").disabled = false;
    };

    document.getElementById("stop").onclick = async () => {
      stream.getTracks().forEach((t) => t.stop());     // turn the mic off (browser icon goes away)
      await ctx.close();
      ws.close();                                      // server saves the WAV on close
      status("Stopped. Check the server for out-N.wav");
      document.getElementById("start").disabled = false;
      document.getElementById("stop").disabled = true;
    };
  </script>
</body>
</html>
```

Notes:
- `ws://${location.host}` connects back to whichever server served the page, so no hard-coded address.
- The mic is requested **inside a click handler**. Browsers only allow audio to start after a user action.
- `stream.getTracks().forEach(t => t.stop())` really releases the mic. Without it, the red recording dot stays on.

### Run it

```bash
npx tsx ex2/server.ts
# open http://localhost:8080 in Chrome, click Start, talk for ~10 s, click Stop
```

### Checklist

1. **Server log:** about 50 chunks per second, each 640 bytes.
2. **Final line:** audio seconds ≈ real seconds.
3. **Listen to `out-1.wav`.** It should sound like you, at normal speed and pitch.
   - Chipmunk or slow motion → sample rate mismatch.
   - Loud static → byte order or format mix-up.
   - Silence → check the mic permission, and print `rms()` of the chunks (Lesson 1, Part 10).
4. **Open it in Audacity.** Speech should show as clear "blobs", with near-flat lines in the pauses.

I tested the server side here: the page and worklet load, and a test client streaming a 1-second tone in 50 chunks produced a correct 1.00-second `out-1.wav`. I couldn't test the real mic from here, so the browser part is yours to try.

---

## Interview questions (with answers)

**1. Why use WebSockets instead of HTTP for a voice agent?**
Audio has to flow continuously in both directions, and the server must be able to speak first. HTTP is one request, one response, client-initiated, with headers on every request. A WebSocket is one long-lived, two-way connection with very small per-message overhead.

**2. How is a WebSocket connection opened?**
With an HTTP request carrying `Upgrade: websocket`. The server answers `101 Switching Protocols`, and the same TCP connection then carries WebSocket messages.

**3. Why do telephony providers send base64 audio inside JSON?**
So audio and control events (start, stop, clear, mark) share one message format with metadata such as the stream ID. The cost is about 33% more data.

**4. Why send audio in small chunks?**
Lower latency (playback starts sooner) and easy interruption (less already-sent audio to cancel on barge-in).

**5. What is the provider's `clear` event for?**
You send TTS audio faster than real time, so the provider buffers it. On barge-in, stopping sending isn't enough: `clear` drops the buffered audio so the caller stops hearing the bot immediately.

**6. How do you keep two simultaneous calls from mixing?**
One WebSocket = one session object holding all that call's state. No shared global state for per-call data.

**7. How do you detect a connection that died without closing?**
Heartbeat: ping each client regularly and terminate any that didn't pong since the last check.

**8. Why AudioWorklet and not ScriptProcessorNode or MediaRecorder?**
MediaRecorder gives compressed audio, not raw PCM. ScriptProcessorNode is deprecated and runs on the main thread, so it glitches when the page is busy. AudioWorklet runs on a dedicated audio thread and gives raw Float32 samples.

**9. Why does `getUserMedia` fail on `http://192.168.1.5:8080` but work on `http://localhost:8080`?**
The mic is only available in a secure context: https or localhost.

**10. Why enable `echoCancellation`?**
Otherwise the bot's own voice from the speakers goes back into the mic, the VAD hears it as user speech, and the bot interrupts itself.

**11. What's `bufferedAmount` and when does it matter?**
Bytes queued in `ws.send()` but not yet sent over the network. It matters when you produce data faster than real time (TTS) or the network is slow. If it keeps growing, you're flooding the connection.

### Output-based questions

- The AudioContext runs at 48 kHz. How many samples does each `process()` call get, and how many ms is that? → **128 samples, about 2.67 ms**
- With the ratio 3, how many 16 kHz samples come out of one `process()` call? → **about 43** (128 ÷ 3)
- How many WebSocket messages per second does the browser send? → **50** (one per 20 ms)
- How many bytes per message? → **640** (320 samples × 2)
- A user talked for 10 s but `out.wav` is 30 s long and sounds slow and deep. Likely cause? → **The 48 kHz samples were sent without downsampling and saved as 16 kHz** (3× too many samples)
- How long is the base64 text for 160 bytes of μ-law? → **216 characters**
- What does this print, and why?
  ```javascript
  const ws = new WebSocket("ws://localhost:8080");
  ws.send("hi");
  ```
  → **An error: "Still in CONNECTING state".** The connection isn't open yet; send inside `onopen`.

---

## Cheat sheet

| Fact | Value |
|---|---|
| HTTP vs WebSocket | Letters vs a phone call |
| Handshake | HTTP `Upgrade: websocket` → `101 Switching Protocols` |
| Message types | Text (JSON events) and binary (raw audio) |
| URLs | `ws://` (local), `wss://` (production, required from https pages) |
| `ws` server events | `connection`, `message (data, isBinary)`, `close`, `error` |
| Browser binary | Set `ws.binaryType = "arraybuffer"` |
| Send timing | Only after `open` |
| Telephony audio | JSON + base64 μ-law 8 kHz; base64 adds ~33% |
| Provider events | `start`, `media`, `stop`; you send `media`, `clear`, `mark` |
| Chunk size | 20–100 ms; small = fast start + easy cancel |
| Session rule | One WebSocket = one `CallSession` object |
| Dead connections | Ping every ~30 s, terminate if no pong |
| Flooding check | `ws.bufferedAmount` |
| Mic access | `getUserMedia`; secure context only (https or localhost); inside a click |
| Mic options | `echoCancellation`, `noiseSuppression`, `autoGainControl`, mono |
| AudioContext rate | Usually 48 kHz (sometimes 44.1 kHz) |
| Raw samples | AudioWorklet; `process()` gets 128 Float32 samples; return `true` |
| Worklet → page | `port.postMessage(buf, [buf])` (transfer, no copy) |
| Downsampling | Carry position across blocks; average each group (cheap low-pass) |
| Per 20 ms at 16 kHz | 320 samples, 640 bytes, 50 messages/s |
| Sanity check | Audio seconds ≈ real seconds; then listen |

---

**Next: Lesson 3**, VAD and end-of-turn detection (guide section 5): printing `speech_start` and `speech_end` while you talk, first with energy (RMS), then with Silero VAD.
