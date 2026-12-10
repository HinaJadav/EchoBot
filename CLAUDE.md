# CLAUDE.md

EchoBot: Phase 0 of **ClinicDesk AI** (a voice agent that answers clinic calls and books appointments in Gujarati, Hindi and English). I learn the voice pipeline by building it step by step, ending with a browser echo bot: mic → VAD → STT → LLM → TTS → speaker, with barge-in and latency logs. I'll explain this code in interviews, so I must understand every line.

## How we work

- Starting a new project or architecture: first write its plan in `docs/progress.md`: phases, then numbered steps (concept + how I check it). Agree the plan, then mark steps ✅ as they're done.
- Agree the approach before building anything beyond a contained bug fix. Direct instructions ("add X", "fix Y") don't need re-confirming.
- Build one **phase** per "next" (no line limit). Inside it, still go step by step: each step's tests pass before the next step starts. Then stop for my review.
- Small edits, not rewrites. Prefer plain, readable code like the existing code: no clever one-liners or dense chained expressions.
- Explaining a phase, in this order, all point-wise (no paragraphs, max ~2 lines per point). I know the basic theory, so skip textbook definitions:
  1. **Flow diagram first**: update the interactive architecture page `docs/architecture/echobot.html` (lanes = where code runs; every box clickable with file, function, in/out, key line, why, what fails without it; labelled wires with data formats; a step-by-step trace of the new path; phase filter). Republish it to the artifact (slug `5202726b-4ec9-4616-aca7-7eefe9788578`) and give me the link. In chat, add only a short ASCII summary of the new path.
  2. **Walk the flow**: follow the diagram hop by hop. At each hop: file + function, what the code does (key lines only), why it's done that way, what fails without it.
  3. **Files changed**: a table of each file → new/edited → one line on its job.
  4. **Proof**: commands I can run + real output, including a failure case.
- If I ask "what is this?", explain from zero with a small example.
- When I ask to explain a whole concept, write `docs/notes/<topic>.md`: from-scratch explanation, code examples, interview / output-based questions with answers, cheat sheet (same style as `docs/lessons/`).
- Record project learnings in `docs/`, not in personal memory. If a lesson is wrong or outdated, tell me and fix both the code and the lesson.
- Before writing a cause or a fix into any doc, run the command that proves it. A wrong explanation in docs is worse than none.
- Never `git commit` or `git push` on your own. Edit files, then stop. I drive git in three separate steps, one word each; do only the step I asked for, then wait:
  - "commit note" → reply with the commit message only, one line, nothing else. Also end every finished step with this line unasked, so I can review and say "commit".
  - "commit" → make that commit. Reply with one short line.
  - "push" → push it. Reply with one short line.
- Never create a branch yourself. Commit and push only to the branch I'm on (`main`); stage only your own files.
- Start every fix or explanation with two lines, each one simple sentence:
  - `PROBLEM: "..."`: what is wrong.
  - `SOLUTION: "..."`: what fixes it.
- End every step with a command I can run myself to watch it work, plus the real output you got. Prove the failure path too, not only the happy one.
- Keep replies short. Use a small example or diagram instead of paragraphs. Don't restate the diff or add next-step menus I didn't ask for.
- Ask before: adding a dependency, changing a provider, restructuring folders, or anything that uses a real API key or costs money (Sarvam etc.).

## Done means

- `npx tsc --noEmit` passes in every project you touched.
- `npm test` passes in `projects/lesson1-audio` if you touched audio code there.
- `npm run check` passes in `echobot/` (tsc + ESLint + Prettier + Vitest). Every step adds tests for its pure logic, and you break the code once to show a test fails.
- The project runs (against `mock-server.ts` where there is one), and you show the real output.
- Say what you could not verify (e.g. no real Sarvam key, no mic or speaker in the cloud container).

## Rules

- Node.js 20+, TypeScript, run with `tsx` (no build step). Libraries: `ws`, `onnxruntime-node` (Silero VAD); HTTP with built-in `fetch`.
- `echobot/` only: ESM (`"type": "module"`, `NodeNext`), Node 20.12+ (`import.meta.dirname`, `process.loadEnvFile`). Layout in `echobot/README.md`: one `src/<topic>/` folder per topic, tests next to code, only `src/config.ts` reads `process.env`. Dev tools: ESLint (flat config + `eslint-config-prettier`), Prettier (defaults), Vitest (`src/*.test.ts`). Lesson projects stay CommonJS.
- Each project is standalone (own `package.json`, own copy of `audio.ts`). Run commands from inside that project's folder.
- Every provider (STT, TTS, LLM) sits behind an interface in `providers.ts`, one adapter class per provider. Session logic never calls a provider directly.
- One WebSocket = one `CallSession`; no per-call data in globals. Load the VAD model once; one VAD state per call.
- Process audio frames in order (promise queue).
- The LLM never writes data. It requests a tool; our code validates and runs it (Phase 1: DB transaction + row lock + unique constraint for bookings).
- Barge-in must stop all three: LLM (`AbortController`), TTS stream, and playback (`clear`).
- Measure latency per step on every turn; report median and p95, including `endSilenceMs`.
- Streaming STT falls back to REST if it fails. A provider error must never leave the caller in silence.
- Keys live only in `.env` (gitignored); `.env.example` holds placeholders. Never print, hard-code or commit keys.
- Commits: author **and** committer `Hina Jadav <hina212002@gmail.com>`. The container's git identity is "Claude", and `--author` alone still leaves Claude as committer on GitHub, so commit with `git -c user.name="Hina Jadav" -c user.email="hina212002@gmail.com" commit -m "..."`. No Claude/AI attribution lines (`Co-Authored-By:`, `Claude-Session:`). Short, present-tense messages.
- Windows machine: give commands that work in PowerShell / the VS Code terminal.

## Audio formats

| Where                | Format                                                                 |
| -------------------- | ---------------------------------------------------------------------- |
| Inside the pipeline  | **PCM16, mono, 16 kHz, little-endian**, `Int16Array`                   |
| Frames from the mic  | 20 ms = 320 samples = 640 bytes                                        |
| Silero VAD           | 512-sample chunks (32 ms) + 64 context samples + per-call state        |
| Phone (Phase 1)      | μ-law, 8 kHz, base64 in JSON; ask TTS for 8 kHz `mulaw` directly       |
| Browser              | Float32 −1..1 at 48 kHz; worklets convert                              |

Debug habit: save a WAV at every stage and listen.

## Traps (each fails silently)

- Wrong speed or pitch = sample-rate mismatch. Loud static = wrong encoding or byte order.
- `Buffer` → `Int16Array`: copy first if `byteOffset` might be odd (see `bufferToInt16`).
- `Int16Array` wraps, it doesn't clamp: clamp to −32768..32767 before storing.
- Garbled text like `â€”` / `âšª` = UTF-8 read as windows-1252: serve `text/html; charset=utf-8` and put `<meta charset="utf-8">` first in `<head>`.
- ESM + `NodeNext`: relative imports need `.js` even for `.ts` files (`import { x } from "./messages.js"`); without it `tsc` fails with TS2835.
- Tool-call `arguments` is a JSON **string** that streams in pieces: join all pieces, then `JSON.parse` inside `try`.
- SSE chunks can cut a line in half: buffer until `\n` before parsing.
- The last streaming chunk can have `choices: []` (usage only): guard before reading `choices[0]`.

## Status

- Lessons 1–5 written; all projects type-check; Lesson 1 tests pass; Lessons 4–5 tested only against `mock-server.ts`.
- `echobot/` Phase C works on real Sarvam REST (2026-12-10, browser, 3 turns): STT (en-IN), LLM with `getClinicInfo` tool call (hours answer matched the tool data; unknown question → "no information", not invented), TTS played back.
- Real Sarvam streaming works (2026-12-10, browser, 6 turns, `STT_STREAM=1 TTS_STREAM=1`): `stt (stream)` transcripts, TTS in chunks, voice-to-voice 1088-1306 ms on normal turns (endSilence 608 ≈ half). Still untested: whether Sarvam's LLM streams tool calls in the standard OpenAI format (the clinic-info turn answered from tool data, but the log doesn't show the stream shape). If a real call fails: read the provider's error, check docs.sarvam.ai, fix the adapter and the mock so they match.
- `echobot/` is my from-scratch rebuild of the echo bot, one step per commit; plan and current step in `docs/progress.md`.
- `echobot/` Phase D (streaming LLM/TTS/STT with REST fallback): streams work on real Sarvam (see above); the REST fallback path is proven on the mock only (`--break-stt-stream`).
- `echobot/` Phase E (barge-in + cough guard): long speech over the bot stops it on a real mic (2026-12-10). Short words ("Stop.", 192 ms voiced) didn't; fixed with `bargeInOnWords` (STT words over the bot → stop), tested on the fixture only, not yet on a real mic.
- `echobot/` Phase F step 16 (latency per step, median/p95, `send-wav --turns 20`) done on the mock.
- Next: real-mic check of short-word barge-in, then step 17 (20+ real turns in en/hi/gu, tune `END_SILENCE_MS`), then Phase 1 (telephony + real booking tools).

## Routing table

| When looking for                                             | Look into                                                             |
| ------------------------------------------------------------ | --------------------------------------------------------------------- |
| Where I am, the phase/step plan, what's next                 | `docs/progress.md`                                                    |
| Phase 0 plan: schedule, topics, 15 interview questions       | `docs/phase0-guide.md`                                                |
| Context for a lesson project (read before changing it)       | `docs/lessons/lesson-01..05-*.md`                                     |
| PCM, WAV, μ-law, resampling + unit tests                     | `projects/lesson1-audio`                                              |
| Browser mic → WebSocket → WAV                                | `projects/lesson2-mic-server`                                         |
| Silero VAD + end-of-turn                                     | `projects/lesson3-vad`                                                |
| Sarvam STT/TTS adapters, LLM tool loop, timed offline turn   | `projects/lesson4-stt-llm-tts`                                        |
| The live echo bot (main project): barge-in, latency          | `projects/lesson5-echo-bot`                                           |
| How to run a project and fix common errors                   | that project's `README.md`                                            |
| My step-by-step rebuild of the echo bot                      | `echobot/`                                                            |
| Interactive architecture diagram of `echobot/` (all phases)  | `docs/architecture/echobot.html`                                      |
| Telephony providers for a real phone number (Phase 1)        | `docs/notes/telephony-options.md`                                     |
| Why OpenAI-compatible first, LLM layers, what LiveKit replaces | `docs/notes/llm-adapters-and-livekit.docx`                          |
| Raw-HTTP LLM calls, level by level                           | `HinaJadav/Learn-LLM`                                                 |

## Keeping this file useful

- A mistake a rule would have prevented → propose the rule here.
- Had to explore to find something → propose a routing row.
- Only facts needed in every session belong here; the rest goes in `docs/`.
