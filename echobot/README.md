# EchoBot

The voice agent itself: browser page + Node.js server. New here? Start with the [main README](../README.md) (what it is, how it works, quick start). This file is the reference. Build plan and current step: [`../docs/progress.md`](../docs/progress.md).

## Run

```
npm install
copy .env.example .env      # PowerShell; its provider values point at the mock
npm run mock                # terminal 1: fake STT / LLM / TTS on :9999 (no key, no cost)
npm start                   # terminal 2: then open http://localhost:8080
```

Talk over the bot to stop it (barge-in). Headphones are safest: on a loud speaker the browser's echo cancellation may let the bot's own voice through, and that stops it.

## Scripts

| Command                                     | Does                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `npm start`                                 | runs the server with `tsx` (no build step)                                                   |
| `npm run mock`                              | fake Sarvam STT/TTS + OpenAI-style LLM on port 9999                                          |
| `npm run mock -- --break-stt-stream`        | same, but the STT WebSocket fails: proves the REST fallback                                  |
| `npm run send-wav -- <file.wav> [port]`     | test caller: plays a 16 kHz mono WAV in as mic frames (port default 8080)                    |
| `npm run send-wav -- <file.wav> --realtime` | same, at 20 ms per frame like a real mic; `--twice` plays it again over the reply (barge-in) |
| `npm run send-wav -- <file.wav> --turns 20` | 20 polite turns in one call; on close the server logs latency median / p95 per step          |
| `npm test`                                  | runs Vitest tests (`src/**/*.test.ts`)                                                       |
| `npm run lint`                              | ESLint                                                                                       |
| `npm run format`                            | Prettier rewrites files                                                                      |
| `npm run check`                             | tsc + ESLint + Prettier check + tests (pre-commit)                                           |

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
│  │                  (sarvam-stt + sarvam-stt-stream, sarvam-tts + sarvam-tts-stream,
│  │                  openai-llm), sse.ts + stream-reply.ts (LLM stream), http.ts helpers
│  ├─ llm/            system prompt, tools (validate + run), askLlm tool loop,
│  │                  sentences.ts (cut the streamed reply into sentences)
│  ├─ latency/        TurnTimer (step times of one turn), percentile, median / p95 table
│  ├─ demo/           guard.ts: demo code check, close codes and texts for limits
│  ├─ mock/           mock-server.ts: fake providers, also used by the tests
│  └─ session/        CallSession: one per WebSocket, all per-call state;
│                     state.ts: listening / thinking / speaking
│                     (tests sit next to the code they test: *.test.ts)
├─ scripts/send-wav.ts  test caller (prints transcript, reply, audio size)
├─ scripts/mock-server.ts  starts src/mock on port 9999
├─ models/silero_vad.onnx
├─ test-data/speech-3s.wav  fixture for the Silero tests
├─ test-data/one-sentence.wav  its first sentence only (0-2.7 s): one turn per play
├─ recordings/        out-N.wav (whole call), utt-N-K.wav (each sentence),
│                     reply-N-K-P.wav (part P of turn K's reply), gitignored
├─ .env.example       placeholders, committed
├─ .env               real values, gitignored
└─ eslint.config.js, tsconfig.json, package.json
```

## Deploy the demo (Vercel)

`api/server.ts` exports the same server as a Vercel Function; `public/` is served as static files. `vercel.json` sets the Mumbai region, a 300 s limit (a call is capped at 180 s) and leaves out onnxruntime's GPU files (344 MB → 47 MB, limit 250 MB).

1. Vercel → **Add New → Project** → import this repo → **Root Directory: `echobot`**.
2. Environment variables: `SARVAM_BASE_URL`, `SARVAM_API_KEY`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `DEMO_CODE`, `MAX_CALL_SECONDS=180`, `MAX_TURNS=20`, `SAVE_RECORDINGS=0` (the function's disk is read-only).
3. Deploy. Share `https://<your-app>.vercel.app/?code=<code>`.

Without `DEMO_CODE` the server refuses to start on Vercel.

## Deploy the demo (Render, alternative)

`../render.yaml` describes one Render web service that serves the page and the socket.

1. Push to GitHub. Render → **New → Blueprint** → pick this repo.
2. Render asks for the secrets (`sync: false`): `SARVAM_API_KEY`, `LLM_API_KEY` (your Sarvam key) and `DEMO_CODE` (any word you share with viewers). They live only in Render, never in git.
3. Deploy. Open the URL, type the code, **Start call**. Share `https://<your-app>.onrender.com/?code=<code>` to skip typing.

Guard (step 19): wrong code → refused before any call state; calls end after `MAX_CALL_SECONDS=180` or `MAX_TURNS=20`; `SAVE_RECORDINGS=0` stores no voices; `REQUIRE_DEMO_CODE=1` stops the server from starting without a code. Free plan sleeps when idle: the first visit takes ~30-60 s.

## Providers (checked against docs.sarvam.ai, Dec 2026)

| Service    | Request                                                                                                                                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| STT        | `POST /speech-to-text`, multipart `file` (WAV), `model=saaras:v4`, `language_code=unknown`, header `api-subscription-key`                                                                                                                          |
| TTS        | `POST /text-to-speech`, JSON `text`, `language_code`, `model=bulbul:v3`, `speaker` (v3 voice, e.g. `shubh`), `speech_sample_rate=16000` (default is 22050!), `output_audio_codec=wav`                                                              |
| LLM        | `POST {LLM_BASE_URL}/chat/completions`, `Authorization: Bearer`, OpenAI tool format, `stream: true` (SSE, last chunk `choices: []`, then `[DONE]`). Sarvam: `https://api.sarvam.ai/v1`, model `sarvam-105b-conversations`                          |
| STT stream | `wss://…/speech-to-text-realtime/ws?language_code=auto&model=saaras:v4&endpointing=manual&encoding=linear16&sample_rate=16000`; send `speech_start`, `{"event":"audio_input","audio":b64}`…, `speech_end`; get `transcript.final {text, language}` |
| TTS stream | `wss://…/text-to-speech/ws?model=bulbul:v3&send_completion_event=true`; send `config` (`output_audio_codec=linear16`, `speech_sample_rate=16000`), `text`, `flush`; get `audio` (base64 raw PCM) … `event final`                                   |

REST and streams (STT, TTS) both work with a real key (browser, 3 and 6 turns). The stream → REST fallback is proven on the mock only. `STT_STREAM=0` / `TTS_STREAM=0` in `.env` switch back to REST.

Errors come back as `{"error":{"message","code"}}`; `checkOk` puts `message` in the log.

## Common errors

| You see                                           | Cause / fix                                                               |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| `Missing SARVAM_API_KEY in .env`                  | copy the provider lines from `.env.example`                               |
| `stt error: fetch failed (ECONNREFUSED)`          | mock (or provider URL) not running: `npm run mock`                        |
| `llm error: LLM failed: HTTP 401 Invalid API key` | wrong `LLM_API_KEY`; the caller still hears "sorry"                       |
| `TTS returned 22050 Hz, expected 16000`           | `speech_sample_rate` missing from the TTS request                         |
| `port 9999 is busy` / `port 8080 is busy`         | a mock / server is already running: use it, or Ctrl+C it first            |
| `stt stream failed (...), using REST`             | stream refused or broke; the turn still works. Read the reason in the log |
| `tts stream failed (...), using REST`             | same for TTS; `TTS stream sent audio/mpeg` = codec not set to `linear16`  |
