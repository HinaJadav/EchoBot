# ClinicDesk AI: Phase 0 (voice pipeline)

Lessons and practice projects for building a voice agent pipeline in Node.js + TypeScript.

| Lesson | Read | Practice project |
|---|---|---|
| 1. Digital audio and μ-law | `docs/lessons/lesson-01-digital-audio-from-zero.md` | `projects/lesson1-audio` |
| 2. WebSockets and browser mic | `docs/lessons/lesson-02-websockets-and-browser-mic.md` | `projects/lesson2-mic-server` |
| 3. VAD and end-of-turn | `docs/lessons/lesson-03-vad-and-end-of-turn.md` | `projects/lesson3-vad` |
| 4. STT, LLM tools, TTS | `docs/lessons/lesson-04-stt-llm-tts.md` | `projects/lesson4-stt-llm-tts` |
| 5. Echo bot: loop, barge-in, latency | `docs/lessons/lesson-05-echo-bot.md` | `projects/lesson5-echo-bot` |

## Quick start

```bash
cd projects/lesson1-audio
npm install
npm test
```

Each project has its own `package.json`. Lessons 4 and 5 need a `.env` (copy `.env.example`), or can run against the included mock server without keys.

### Run the echo bot (Phase 0 milestone)

```bash
cd projects/lesson5-echo-bot
npm install
npm start
```

No API keys? Use the mock server (three terminals):

```bash
npm run mock
npm run start:mock
npm run test:caller
```

## Status

- Lessons 1–5 written; all projects type-check (`npx tsc --noEmit`); Lesson 1 tests pass.
- Lessons 4–5 tested only against `mock-server.ts`, not yet with real Sarvam APIs.
- Next: run the echo bot with real keys, measure median/p95 latency over 20+ turns, tune `END_SILENCE_MS`, then Phase 1 (phone calls + real booking tools).

## Folders

| Path | What |
|---|---|
| `docs/phase0-guide.md` | Phase 0 plan: schedule, topics, interview questions |
| `docs/lessons/` | Lessons 1–5 |
| `docs/notes/` | Concept guides |
| `projects/` | One standalone project per lesson |

`CLAUDE.md` holds the instructions Claude Code reads automatically.
