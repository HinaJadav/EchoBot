# Lesson 4: STT → LLM (with a tool) → TTS

## Files

| File | What it does |
|---|---|
| `providers.ts` | Interfaces + Sarvam STT, Sarvam TTS and OpenAI-compatible LLM adapters |
| `turn.ts` | Sentence splitter, fake `getClinicInfo` tool, the tool-calling loop (`runTurn`) |
| `prompt.ts` | System prompt |
| `stt-test.ts` | Transcribe one WAV (16 kHz) and time it |
| `tts-test.ts` | Speak one Gujarati sentence with 3 voices → `tts-<voice>.wav` |
| `chat.ts` | Console chat with tool calling |
| `pipeline.ts` | Full offline turn: WAV → STT → LLM → TTS → `reply.wav`, with timings |
| `mock-server.ts` | Fake Sarvam + LLM server, for testing without keys |
| `audio.ts` | Lesson 1 helpers |

## Setup

```bash
npm install
cp .env.example .env        # Windows: copy .env.example .env
# then put your keys in .env
```

## Run

```bash
npm run stt -- path/to/utt-1-1.wav gu-IN     # use a WAV from Exercise 3 (16 kHz)
npm run tts
npm run chat                                  # empty line to quit
npm run pipeline -- path/to/utt-1-1.wav
```

## Test without keys

Terminal 1: `npm run mock`
Terminal 2: `npm run chat:mock` or `npm run pipeline:mock -- path/to/any-16k.wav`

The mock returns fixed answers and beeps instead of speech: it only proves the plumbing works.
