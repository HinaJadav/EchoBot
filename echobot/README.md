# EchoBot

My step-by-step rebuild of the voice echo bot. Plan and current step: `../docs/progress.md`.

## Run

```
npm install
copy .env.example .env      # PowerShell; its provider values point at the mock
npm run mock                # terminal 1: fake STT / LLM / TTS on :9999 (no key, no cost)
npm start                   # terminal 2: then open http://localhost:8080
```

Use headphones: until barge-in (Phase E) the bot can hear its own voice from the speaker.

## Scripts

| Command                          | Does                                                  |
| -------------------------------- | ----------------------------------------------------- |
| `npm start`                      | runs the server with `tsx` (no build step)            |
| `npm run mock`                   | fake Sarvam STT/TTS + OpenAI-style LLM on port 9999   |
| `npm run send-wav -- <file.wav>` | test caller: plays a 16 kHz mono WAV in as mic frames |
| `npm test`                       | runs Vitest tests (`src/**/*.test.ts`)                |
| `npm run lint`                   | ESLint                                                |
| `npm run format`                 | Prettier rewrites files                               |
| `npm run check`                  | tsc + ESLint + Prettier check + tests (pre-commit)    |

## Structure

```
echobot/
├─ public/            browser files, served as they are
│  ├─ index.html      page: mic buttons, turn status
│  ├─ mic-processor.js  AudioWorklet (audio thread)
│  ├─ pcm-convert.js  Float32 48 kHz → Int16 16 kHz frames (also tested in Node)
│  ├─ player-processor.js  AudioWorklet that plays the bot's voice
│  └─ pcm-play.js     Int16 16 kHz → Float32 48 kHz player queue (also tested in Node)
├─ src/
│  ├─ server.ts       entry point: HTTP + WebSocket wiring, loads the VAD model once
│  ├─ config.ts       the only file that reads .env / process.env
│  ├─ protocol/       messages on the socket
│  ├─ audio/          PCM16 helpers, WAV encoder
│  ├─ vad/            rechunker, energy, Silero, turn detector, utterance + pre-roll
│  ├─ providers/      providers.ts (interfaces) + one adapter per provider
│  │                  (sarvam-stt, sarvam-tts, openai-llm), http.ts helpers
│  ├─ llm/            system prompt, tools (validate + run), askLlm tool loop
│  ├─ mock/           mock-server.ts: fake providers, also used by the tests
│  └─ session/        CallSession: one per WebSocket, all per-call state
│                     (tests sit next to the code they test: *.test.ts)
├─ scripts/send-wav.ts  test caller (prints transcript, reply, audio size)
├─ scripts/mock-server.ts  starts src/mock on port 9999
├─ models/silero_vad.onnx
├─ test-data/speech-3s.wav  fixture for the Silero tests
├─ recordings/        out-N.wav (whole call), utt-N-K.wav (each sentence),
│                     reply-N-K.wav (bot's spoken reply), gitignored
├─ .env.example       placeholders, committed
├─ .env               real values, gitignored
└─ eslint.config.js, tsconfig.json, package.json
```

## Providers (checked against docs.sarvam.ai, Dec 2026; not yet tried with a real key)

| Service | Request                                                                                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| STT     | `POST /speech-to-text`, multipart `file` (WAV), `model=saaras:v4`, `language_code=unknown`, header `api-subscription-key`                                                             |
| TTS     | `POST /text-to-speech`, JSON `text`, `language_code`, `model=bulbul:v3`, `speaker` (v3 voice, e.g. `shubh`), `speech_sample_rate=16000` (default is 22050!), `output_audio_codec=wav` |
| LLM     | `POST {LLM_BASE_URL}/chat/completions`, `Authorization: Bearer`, OpenAI tool format. Sarvam: `https://api.sarvam.ai/v1`, model `sarvam-105b-conversations`                            |

Errors come back as `{"error":{"message","code"}}`; `checkOk` puts `message` in the log.

## Common errors

| You see                                           | Cause / fix                                                    |
| ------------------------------------------------- | -------------------------------------------------------------- |
| `Missing SARVAM_API_KEY in .env`                  | copy the provider lines from `.env.example`                    |
| `stt error: fetch failed (ECONNREFUSED)`          | mock (or provider URL) not running: `npm run mock`             |
| `llm error: LLM failed: HTTP 401 Invalid API key` | wrong `LLM_API_KEY`; the caller still hears "sorry"            |
| `TTS returned 22050 Hz, expected 16000`           | `speech_sample_rate` missing from the TTS request              |
| `port 9999 is busy` / `port 8080 is busy`         | a mock / server is already running: use it, or Ctrl+C it first |
