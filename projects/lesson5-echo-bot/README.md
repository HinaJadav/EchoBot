# Lesson 5: The echo bot (Phase 0 milestone)

Browser mic → VAD → streaming STT → LLM (with a tool) → streaming TTS → browser speaker,
with barge-in and a latency log on every turn.

## Files

| File | What it does |
|---|---|
| `server.ts` | Serves the page; one `CallSession` per WebSocket connection |
| `session.ts` | **The conversation loop**: states, VAD → STT → LLM → TTS, barge-in, latency log |
| `streaming.ts` | Sarvam streaming STT (`SttStream`) and streaming TTS (`TtsStream`) |
| `providers.ts` | Lesson 4 adapters (REST STT as fallback, OpenAI-compatible LLM) |
| `turn.ts`, `prompt.ts` | Lesson 4 tool loop, sentence splitter, system prompt |
| `vad.ts`, `silero_vad.onnx` | Lesson 3 VAD |
| `audio.ts` | Lesson 1 helpers |
| `public/index.html` | The call page: Start / End, transcript and latency per turn |
| `public/mic-processor.js` | Lesson 2: mic → 16 kHz PCM16 chunks |
| `public/player-processor.js` | Plays the bot's audio; `clear` stops it instantly |
| `mock-server.ts` | Fake Sarvam + LLM, to test without keys |
| `test-caller.ts` | Fake browser: speaks `speech-sample.wav`, interrupts the bot once |

`silero_vad.onnx` and `speech-sample.wav` come from the Silero VAD project (MIT licence).

## Run (real services)

```bash
npm install
cp .env.example .env     # Windows: copy .env.example .env, then add your keys
npm start
```

Open **http://localhost:8080** in Chrome, click **Start call**, and talk. **Use headphones** for the first tests.

## Run without keys

```bash
npm run mock             # terminal 1: fake Sarvam + LLM
npm run start:mock       # terminal 2: the echo bot, pointed at the mock
npm run test:caller      # terminal 3: a fake caller (or open the page and talk; replies are beeps)
```
