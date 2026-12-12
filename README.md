# EchoBot: a real-time voice agent, built from scratch

Talk to a clinic receptionist in your browser, in **English, Hindi or Gujarati**, and it talks back. You can interrupt it mid-sentence, like a real person.

The voice pipeline is hand-written in Node.js + TypeScript, with no voice-agent framework (LiveKit, Pipecat, ...). The only runtime libraries are `ws` (WebSocket) and `onnxruntime-node` (runs the voice-detection model).

> This is Phase 0 of **ClinicDesk AI**, a planned agent that answers clinic phone calls and books appointments. Today it runs in the browser and answers questions. Phone calls and booking are not built yet.

## What it does

- **Streams everything**: speech-to-text, LLM and text-to-speech overlap, so the first sentence is spoken while the LLM is still writing the rest.
- **Barge-in**: talk over the bot and it stops the LLM, the text-to-speech and the playback. A cough doesn't stop it.
- **Remembers what you heard**: after an interruption, the chat history keeps only the part that was played.
- **Uses tools, doesn't invent**: timings, address and doctors come from a `getClinicInfo` tool that our code validates and runs.
- **Survives failures**: if a speech stream breaks, it falls back to REST. If speech-to-text or the LLM fails, the caller hears "sorry" instead of silence.
- **Measures itself**: latency per step on every turn, with median and p95 when the call ends.
- **Runs without API keys**: a mock server fakes all three providers.

## How it works

```mermaid
flowchart LR
  subgraph Browser
    MIC["Mic<br/>AudioWorklet"]
    SPK["Speaker<br/>AudioWorklet"]
  end
  subgraph Server["Node.js server: one CallSession per call"]
    VAD["Silero VAD<br/>+ end-of-turn"]
    STT["STT adapter"]
    LLM["LLM loop<br/>+ tools"]
    SPLIT["Sentence<br/>splitter"]
    TTS["TTS adapter"]
  end
  MIC -- "20 ms frames, PCM16 16 kHz" --> VAD
  VAD -- "your speech" --> STT
  STT -- "text + language" --> LLM
  LLM -- "tokens" --> SPLIT
  SPLIT -- "one sentence" --> TTS
  TTS -- "audio chunks" --> SPK
  VAD -. "barge-in: stop + clear" .-> SPK
```

One turn, step by step:

1. **Mic → server**: the browser converts the mic to 16 kHz PCM16 and sends a 20 ms frame at a time over a WebSocket.
2. **VAD** (voice activity detection): Silero gives each 32 ms chunk a speech probability. About 600 ms of silence means "you finished".
3. **STT** (speech-to-text): audio streams to Sarvam while you speak, so the text is ready soon after you stop.
4. **LLM**: streams the reply. If it needs clinic details it asks for a tool; our code runs it and sends the result back.
5. **TTS** (text-to-speech): each finished sentence is spoken at once, in order.
6. **Interrupting**: if you speak over the reply, the server aborts the LLM and TTS and tells the browser to drop its queued audio.

For more detail, download [`docs/architecture/echobot.html`](docs/architecture/echobot.html) and open it in a browser: an interactive diagram where every box shows its file, function, input and output.

## Try it without API keys

You need [Node.js](https://nodejs.org) 22.13 or newer.

```bash
git clone https://github.com/HinaJadav/EchoBot.git
cd EchoBot/echobot
npm ci
cp .env.example .env    # already points at the mock server
```

Then use two terminals, both inside `echobot/`:

```bash
npm run mock            # terminal 1: fake STT, LLM and TTS
npm start               # terminal 2: the bot
```

Open <http://localhost:8080>, press **Start call** and speak. Use headphones: on a loud speaker the bot can hear itself.

**What to expect:** the mock doesn't understand you. It returns scripted sentences and plays a beep as the voice. It shows the pipeline working, for free; real conversation needs the keys below.

No microphone? Play a recorded caller into the running server from a third terminal:

```bash
npm run send-wav -- test-data/one-sentence.wav --turns 3
```

The server prints each turn, then a latency table (real output, mock providers):

```text
[call 1] turn 2: heard "What time do you open?" (en-IN)
[call 1] turn 2: latency endSilence 608 + wait 1 + stt 151 + llm 717 + tts 24 = voice-to-voice 1501 ms
[call 1] latency over 3 turns (ms):
[call 1]   step         median    p95
[call 1]   voiceToVoice   1098   1501
```

## Have a real conversation

Get a key from [Sarvam AI](https://dashboard.sarvam.ai) and change these lines in `echobot/.env`. Calls use your Sarvam credits.

```ini
SARVAM_BASE_URL=https://api.sarvam.ai
SARVAM_API_KEY=<your key>
LLM_BASE_URL=https://api.sarvam.ai/v1
LLM_API_KEY=<your key>
LLM_MODEL=sarvam-105b-conversations
```

Restart `npm start` (the mock isn't needed) and try:

- "What time does the clinic open?"
- "डॉक्टर कौन है?" (Who is the doctor?)
- "ક્લિનિક ક્યાં આવેલું છે?" (Where is the clinic?)
- Say "Stop" while it is answering.

The LLM can be any OpenAI-compatible API that supports streaming and tool calls. Every setting is explained in [`echobot/.env.example`](echobot/.env.example). `.env` is gitignored: never commit it.

To put it online, follow [Deploy the demo](echobot/README.md#deploy-the-demo-render). The Render setup requires an access code and limits each call, because every call spends your credits.

## Latency

Voice-to-voice = from when you stop talking until the server sends the first reply audio. These are normal turns from one real English call on Sarvam:

| Step                                      | Time (ms)     |
| ----------------------------------------- | ------------- |
| End-of-speech silence (a setting we pick) | 608           |
| Speech-to-text                            | 15-264        |
| LLM, until the first sentence             | 177-312       |
| Text-to-speech, until the first audio     | 227-266       |
| **Voice-to-voice**                        | **1088-1306** |

This was a 6-turn call, not a benchmark, and it excludes the network to the browser. About half the time is the silence we wait for before deciding you have finished. Lowering `END_SILENCE_MS` makes replies faster but cuts people off more often.

## Find your way around the code

The main project is [`echobot/`](echobot). Good files to read first, in this order:

| File                                                                               | Job                                                                 |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [`src/server.ts`](echobot/src/server.ts)                                           | Entry point: serves the page, opens one `CallSession` per WebSocket |
| [`src/session/call-session.ts`](echobot/src/session/call-session.ts)               | The heart: runs a call from audio frames to spoken reply            |
| [`src/vad/turn-detector.ts`](echobot/src/vad/turn-detector.ts)                     | Decides when you started and finished speaking                      |
| [`src/providers/providers.ts`](echobot/src/providers/providers.ts)                 | Interfaces for STT, LLM and TTS; write an adapter to swap provider  |
| [`src/llm/ask.ts`](echobot/src/llm/ask.ts), [`tools.ts`](echobot/src/llm/tools.ts) | The LLM tool loop, and the tool itself                              |
| [`src/session/barge-in.ts`](echobot/src/session/barge-in.ts)                       | Cough or interruption? And how much did the caller hear?            |

Tests sit next to the code as `*.test.ts`. Inside `echobot/`, `npm run check` runs type-check, lint, format check and tests. All commands, the folder tree, provider request formats and common errors are in [`echobot/README.md`](echobot/README.md).

## Learn it step by step

I built this to learn how voice agents work. Each lesson explains one layer from zero and has its own small, standalone project:

| Lesson                                                                                | Project                                                         |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| [1. Digital audio from zero](docs/lessons/lesson-01-digital-audio-from-zero.md)       | [`lesson1-audio`](projects/lesson1-audio)                       |
| [2. WebSockets and browser mic](docs/lessons/lesson-02-websockets-and-browser-mic.md) | [`lesson2-mic-server`](projects/lesson2-mic-server)             |
| [3. VAD and end-of-turn](docs/lessons/lesson-03-vad-and-end-of-turn.md)               | [`lesson3-vad`](projects/lesson3-vad)                           |
| [4. STT, LLM tools, TTS](docs/lessons/lesson-04-stt-llm-tts.md)                       | [`lesson4-stt-llm-tts`](projects/lesson4-stt-llm-tts)           |
| [5. Echo bot: loop, barge-in, latency](docs/lessons/lesson-05-echo-bot.md)            | [`lesson5-echo-bot`](projects/lesson5-echo-bot) (first version) |

`echobot/` is the cleaner rebuild of lesson 5, with tests, the new page and deployment. Its build log is [`docs/progress.md`](docs/progress.md).

## Status

**Works on real Sarvam, in the browser:** streaming speech-to-text and text-to-speech, clinic questions through the tool, and stopping the bot by talking over it.

**Not proven yet:**

- Hindi and Gujarati are supported in code, but haven't been measured on real calls.
- Stopping the bot with one short word ("Stop") passes tests, but hasn't been re-checked on a real mic.
- REST fallback is proven against the mock only.

**Next:** 20+ real turns in all three languages, then Phase 1: phone calls and real appointment booking.

The clinic is a demo: its details are sample data in [`tools.ts`](echobot/src/llm/tools.ts).
