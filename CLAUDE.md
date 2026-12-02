# CLAUDE.md: ClinicDesk AI, Phase 0 (voice pipeline learning)

## Who I am and what this is

- I'm Hina, pipeline lead for **ClinicDesk AI**: a voice agent that answers clinic phone calls and books appointments, in Gujarati, Hindi and English.
- This repo is **Phase 0: learning the voice pipeline** by building it step by step, ending with a browser **echo bot** (mic → VAD → STT → LLM → TTS → speaker, with barge-in and latency logs).
- I'm learning. I want to understand every line, not just get working code. I'll explain this code in job interviews.

## How to help me

- **Teach, don't just do.** When you write or change code, explain what each new part does and why, in simple English. If I ask "what is this?", explain from zero with a small example.
- **Keep chat answers short and clear.** Use a small example or diagram instead of long paragraphs.
- **When I ask to explain a whole concept** (not a quick question), write a guide in `docs/notes/<topic>.md`: from-scratch explanation, code examples, interview / output-based questions with answers, and a cheat sheet. Same style as `docs/lessons/`.
- **Small steps.** Change one thing, run it, check it, then the next. Don't rewrite whole files when a small edit will do.
- **Ask before** adding a new dependency, changing a provider, or restructuring folders.
- If something in the lessons is wrong or outdated, tell me and fix both the code and the lesson.

## Folder map

```
docs/phase0-guide.md          original Phase 0 plan (schedule, topics, 15 interview questions)
docs/lessons/lesson-01..05    my lessons: read these for context before changing a project
docs/notes/                   new concept guides go here
projects/lesson1-audio        PCM, WAV, μ-law, resampling + unit tests
projects/lesson2-mic-server   browser mic → WebSocket → out-N.wav
projects/lesson3-vad          Silero VAD + end-of-turn → one WAV per utterance
projects/lesson4-stt-llm-tts  Sarvam STT/TTS adapters, LLM tool loop, timed offline pipeline
projects/lesson5-echo-bot     the live echo bot (Phase 0 milestone): main project from now on
```

Each project is **standalone** (own `package.json`, own copy of `audio.ts`). Run commands from inside that project's folder.

## Tech stack and commands

- Node.js 20+, TypeScript, run with `tsx` (no build step). Windows machine; use commands that work in PowerShell / VS Code terminal.
- Libraries: `ws` (WebSockets), `onnxruntime-node` (Silero VAD). HTTP calls use built-in `fetch`.
- Install: `npm install` in the project folder.
- Type-check: `npx tsc --noEmit`. **Run it after every code change.**
- Lesson 1 tests: `npm test` in `projects/lesson1-audio`.
- Echo bot: `npm start` (real services, needs `.env`), or without keys: `npm run mock` + `npm run start:mock` + `npm run test:caller`.

## Audio rules (most bugs break one of these)

| Where | Format |
|---|---|
| Inside the pipeline | **PCM16, mono, 16 kHz, little-endian**, `Int16Array` |
| Frames from the mic | 20 ms = 320 samples = 640 bytes |
| Silero VAD | 512-sample chunks (32 ms) + 64 context samples + per-call state |
| Phone (Phase 1) | μ-law, 8 kHz, base64 in JSON; ask TTS for 8 kHz `mulaw` directly |
| Browser | Float32 −1..1 at 48 kHz; worklets convert |

- Wrong speed or pitch = sample rate mismatch. Loud static = wrong encoding or byte order.
- Buffer → Int16Array: copy first if `byteOffset` might be odd (see `bufferToInt16`).
- Clamp before storing into `Int16Array` (it wraps, it doesn't clamp).
- **Debug habit: save a WAV at every stage and listen.**

## Architecture rules

- Every provider (STT, TTS, LLM) sits behind an interface in `providers.ts`; one adapter class per provider. Never call a provider directly from the session logic.
- One WebSocket = one `CallSession`; no per-call data in globals. Load the VAD model once; one VAD state per call.
- Process audio frames in order (promise queue).
- The LLM never writes data. It requests a tool; our code validates and runs it (Phase 1: DB transaction + row lock + unique constraint for bookings).
- Barge-in must stop all three: LLM (`AbortController`), TTS stream, and playback (`clear`).
- Measure latency per step on every turn; report median and p95 including `endSilenceMs`.
- Streaming STT must fall back to REST if it fails. A provider error must never leave the caller in silence.

## Secrets

- API keys live only in `.env` (copy from `.env.example`). Never print them, hard-code them, or commit `.env`.

## Git commits

- Commit as me: always use `--author="Hina Jadav <105739881+HinaJadav@users.noreply.github.com>"` (the cloud container's git identity is "Claude", so don't rely on it).
- Do NOT add `Co-Authored-By:`, `Claude-Session:` or any other Claude/AI attribution lines to commit messages or PR descriptions.
- Commit messages: short, present tense, describe what changed (e.g. "Add VAD end-of-turn detection").

## Current status

- Lessons 1–5 written. All projects type-check; Lesson 1 tests pass; Lessons 4–5 tested only against `mock-server.ts`.
- **Not yet tested with real Sarvam APIs:** REST STT/TTS, streaming STT/TTS, and whether Sarvam's LLM returns streaming tool calls in the standard OpenAI format. If a real call fails, read the provider's error message first, check docs.sarvam.ai, then fix the adapter (and the mock, so they match).
- Next: run the echo bot with real keys, collect median/p95 over 20+ turns, tune `END_SILENCE_MS`, then Phase 1 (telephony WebSocket + real booking tools).
