# EchoBot

My step-by-step rebuild of the voice echo bot. Plan and current step: `../docs/progress.md`.

## Run

```
npm install
copy .env.example .env      # PowerShell; edit .env if needed
npm start                   # then open http://localhost:8080
```

## Scripts

| Command                          | Does                                                  |
| -------------------------------- | ----------------------------------------------------- |
| `npm start`                      | runs the server with `tsx` (no build step)            |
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
│  └─ pcm-convert.js  Float32 48 kHz → Int16 16 kHz frames (also tested in Node)
├─ src/
│  ├─ server.ts       entry point: HTTP + WebSocket wiring, loads the VAD model once
│  ├─ config.ts       the only file that reads .env / process.env
│  ├─ protocol/       messages on the socket
│  ├─ audio/          PCM16 helpers, WAV encoder
│  ├─ vad/            rechunker, energy, Silero, turn detector, utterance + pre-roll
│  └─ session/        CallSession: one per WebSocket, all per-call state
│                     (tests sit next to the code they test: *.test.ts)
├─ scripts/send-wav.ts  test caller
├─ models/silero_vad.onnx
├─ test-data/speech-3s.wav  fixture for the Silero tests
├─ recordings/        out-N.wav (whole call), utt-N-K.wav (each sentence), gitignored
├─ .env.example       placeholders, committed
├─ .env               real values, gitignored
└─ eslint.config.js, tsconfig.json, package.json
```

Later steps add `src/providers/` the same way.
