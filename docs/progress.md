# Progress: echobot/ build plan

`echobot/` is my from-scratch rebuild of the echo bot (the reference is `projects/lesson5-echo-bot`).
One "next" = one phase, built step by step (each step: one concept + one check + tests pass), explained as flow diagram → walk the flow → files → proof.

Status: ✅ done · ▶ next · ⬜ later

## Phase A: Audio in (browser → server)

| #   | Step                        | I learn                                                        | Check it works                                  | Status |
| --- | --------------------------- | -------------------------------------------------------------- | ----------------------------------------------- | ------ |
| 0   | Page server + WebSocket hello | HTTP vs WebSocket, one socket = one call                     | page says "connected", server logs the hello    | ✅     |
| 1a  | Server: frames → WAV (tone test) | PCM16, 640-byte frames, odd-offset copy, WAV header, `CallSession` | tone client → `out-N.wav` is 1 s of 440 Hz  | ✅     |
| 1b  | Browser mic → worklet → socket | AudioWorklet, Float32 48 kHz → Int16 16 kHz, 320-sample frames | `out-N.wav` plays my voice at normal speed      | ✅     |

## Phase B: Hearing turns (VAD)

| #   | Step                        | I learn                                                         | Check it works                                    | Status |
| --- | --------------------------- | --------------------------------------------------------------- | ------------------------------------------------- | ------ |
| 2   | Re-chunk 320 → 512 samples + energy meter | why VAD needs other chunk sizes, RMS energy       | log shows loud/quiet per 32 ms chunk              | ✅     |
| 3   | Silero VAD                  | ONNX model loaded once, per-call state, 64 context samples      | log prints speech probability 0..1 while talking  | ✅     |
| 4   | End-of-turn                 | speech start/end, `END_SILENCE_MS`, pre-roll                    | one `utt-N.wav` per sentence, first word not cut  | ✅     |

## Phase C: Understand and reply (one turn at a time, mock first)

| #   | Step                        | I learn                                                        | Check it works                                   | Status |
| --- | --------------------------- | -------------------------------------------------------------- | ------------------------------------------------ | ------ |
| 5   | `providers.ts` + mock server | interfaces, one adapter per provider, why a mock              | mock server answers STT / LLM / TTS requests     | ✅     |
| 6   | STT (REST)                  | sending a WAV, reading the transcript                          | each utterance prints its text                   | ✅     |
| 7   | LLM chat with history       | messages array, system prompt, history per call                | bot replies in text, remembers the last turn     | ✅     |
| 8   | LLM tool loop               | tool call → validate args → run → send result back             | "what time do you open?" uses `getClinicInfo`    | ✅     |
| 9   | TTS (REST) + browser player | audio back over the socket, player worklet                     | I hear the reply in the browser                  | ✅ (mock tone; hear it yourself) |

## Phase D: Real-time (streaming)

| #   | Step                        | I learn                                                        | Check it works                                   | Status |
| --- | --------------------------- | -------------------------------------------------------------- | ------------------------------------------------ | ------ |
| 10  | Conversation states + frame queue | listening / thinking / speaking, frames in order (promise queue) | log shows state changes, no frames lost   | ✅     |
| 11  | Streaming LLM + sentence split | SSE, half lines, `choices: []`, speak sentence 1 early      | TTS starts before the LLM finishes               | ✅ (mock)     |
| 12  | Streaming TTS               | audio chunks while TTS is still generating                     | first audio arrives sooner than step 9           | ✅ (mock)     |
| 13  | Streaming STT + REST fallback | open/close per turn, fall back when it fails                 | kill the stream → turn still works via REST      | ✅ (mock)     |

Phase D on the mock (2026-12-10, `test-data/speech-3s.wav`, 2 turns):

- Step 10: `frames: 150 in, 150 through VAD`; states `listening → thinking → speaking → listening` per turn.
- Step 11: sentence 1 sent to the caller at +331 ms, LLM finished at +548 ms.
- Step 12: first audio of a sentence 415 ms → 35 ms (REST vs stream; mock TTS = 5× real time).
- Step 13: `npm run mock -- --break-stt-stream` → `stt stream failed (...), using REST`, both turns answered.
- Not tried on real Sarvam yet: TTS WebSocket (`linear16` chunks), realtime STT (`endpointing=manual`), LLM `stream: true` with tool calls. `STT_STREAM=0` / `TTS_STREAM=0` switch each back to REST.

## Phase E: Barge-in

| #   | Step                        | I learn                                                        | Check it works                                   | Status |
| --- | --------------------------- | -------------------------------------------------------------- | ------------------------------------------------ | ------ |
| 14  | Barge-in                    | stop all three: `AbortController`, TTS stream, playback `clear`; fix history | talking over the bot stops it at once | ✅ (mock) |
| 15  | False barge-in guard        | minimum speech time, coughs vs words                           | a cough doesn't interrupt, a word does           | ✅ (mock) |

Phase E on the mock (2026-12-10, `npm run send-wav -- test-data/speech-3s.wav 8090 --twice`):

- Step 14: caller talks over the reply at 3.61 s → `clear` at 3.89 s; history keeps "You said:" (what played), not the full reply. Turn 3 still answers "Your name is Hina."
- Step 14 bug found by the run: barge-in only on `speech_start` missed a caller who was already mid-sentence when the bot started (bot talked 3 s over them). Fix: check every chunk (`detector.isSpeaking && state speaking`).
- Step 15: the fixture's 0.3 s burst over the bot no longer stops it; real speech needs 300 ms voiced (`BARGE_IN_MS`) after it overlaps the bot.
- Server knows "still playing" from a playback clock (chunks play back to back), not from browser messages. Phase 1 phone: Twilio `mark` events can replace it.
- Not tried yet: a real mic + speaker (echo of the bot's own voice), real Sarvam streams.

## Phase F: Measure and go real

| #   | Step                        | I learn                                                        | Check it works                                   | Status |
| --- | --------------------------- | -------------------------------------------------------------- | ------------------------------------------------ | ------ |
| 16  | Latency per step + test caller | timestamps per step, median and p95, `endSilenceMs`         | report printed after 20 mock turns               | ▶      |
| 17  | Real Sarvam keys (ask first) | real errors, real numbers, tuning `END_SILENCE_MS`            | median/p95 from 20+ real turns in 3 languages    | ◐ REST works (see below) |

Step 17 so far (2026-12-10, real Sarvam REST, browser, 3 turns, Phase C code unchanged):

- Turn 1: STT heard "Hello, my name is Hina Jadhav..." (en-IN); LLM replied as Shree Clinic receptionist; TTS 7.34 s.
- Turn 2: "time of Shree Clinic" → "open Monday to Saturday from 10 am to 1 pm and 5 pm to 8 pm" (matches `getClinicInfo`); TTS 4.86 s.
- Turn 3: emergency question → "no information" (did not invent); TTS 9.05 s.
- Still open: streaming STT/TTS/LLM on real Sarvam, latency median/p95, Gujarati and Hindi turns.

Phase 0 is done when the checklist at the end of `docs/lessons/lesson-05-echo-bot.md` is ticked.

## Phase 1 (after Phase 0): the phone

- Browser mic/player → telephony WebSocket (μ-law 8 kHz, base64 JSON, provider `clear` event).
- `getClinicInfo` → real booking tools backed by the database (transaction + row lock + unique constraint).
- Steps get planned here before Phase 1 starts.
