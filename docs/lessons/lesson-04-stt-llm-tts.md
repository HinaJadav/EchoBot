# Lesson 4: STT, LLM Tool Calling and TTS

**Covers:** Phase 0 guide section 6
**Builds on:** Lesson 3 (each utterance saved as a 16 kHz WAV)
**By the end you can:** turn a caller's speech into text, get a reply from an LLM that can call your backend through tools, turn the reply into speech, and measure how long each step takes (Exercise 4).
**Project:** `lesson4-stt-llm-tts.zip` (all code below, ready for VS Code)

The Sarvam details here (model names, endpoints, fields) are from Sarvam's docs as of 2 Dec 2026. APIs change, so if something fails, check docs.sarvam.ai first.

---

## Part 1: The three services

Until now, everything ran on your own computer. Now we send audio and text to three AI services over the internet:

```
 utterance (16 kHz PCM)
        │
        ▼
  ┌──────────┐   "કાલે ક્લિનિક કેટલા વાગે ખુલે છે?"
  │   STT    │ ─────────────────────────────────┐
  └──────────┘                                  ▼
                                          ┌──────────┐  needs data?  ┌────────────────┐
                                          │   LLM    │ ────────────► │ YOUR backend   │
                                          │          │ ◄──────────── │ (getClinicInfo)│
                                          └──────────┘    result     └────────────────┘
                                                │ "ક્લિનિક સવારે 10 વાગે ખુલે છે।"
                                                ▼
                                          ┌──────────┐
                                          │   TTS    │ ──► reply audio (16 kHz PCM)
                                          └──────────┘
```

| Service | In | Out | We use |
|---|---|---|---|
| **STT** (speech-to-text) | Audio | Text | Sarvam **Saaras v4** |
| **LLM** (large language model) | Conversation so far + tools | Reply text, or a request to run a tool | Any OpenAI-compatible API (default: Sarvam **sarvam-105b**) |
| **TTS** (text-to-speech) | Text | Audio | Sarvam **Bulbul v3** |

Why Sarvam for STT and TTS: it's built for Indian languages, including **Gujarati, Hindi and Indian English**, and handles people mixing them in one sentence.

---

## Part 2: Setup: API keys and `.env`

1. Create an account at **dashboard.sarvam.ai** and copy your API key.
2. In the project folder, copy `.env.example` to `.env` and put the key in:

```bash
SARVAM_API_KEY=your-sarvam-key

LLM_BASE_URL=https://api.sarvam.ai/v2
LLM_API_KEY=your-sarvam-key
LLM_MODEL=sarvam-105b
```

3. `npm install`

**Why `.env`:** keys are passwords. They must never be written in code or committed to Git. `.gitignore` already excludes `.env`. The scripts load it with `tsx --env-file=.env`, and the code reads it with `process.env.SARVAM_API_KEY`.

**Every Sarvam request** sends the key in a header:
```
api-subscription-key: your-sarvam-key
```

---

## Part 3: Interfaces: why every provider sits behind one

The rest of the app should never know *which* company does STT, TTS or the LLM. It only knows an **interface**:

```typescript
export interface SpeechToText {
  transcribe(pcm16k: Int16Array, lang: Lang | "unknown"): Promise<{ text: string; lang: string | null }>;
}
export interface TextToSpeech {
  synthesize(text: string, lang: Lang, voice: string): Promise<Int16Array>; // PCM16 at 16 kHz
}
export interface LanguageModel {
  stream(messages: ChatMessage[], tools: Tool[], signal?: AbortSignal): AsyncIterable<LlmEvent>;
}
```

Each provider gets one **adapter** class that implements an interface (`SarvamStt`, `SarvamTts`, `OpenAiCompatibleLlm`).

Why this matters for you:
- **Swapping providers is one line.** If Google's Gujarati STT turns out better, you write `GoogleStt` and change one `new`. Nothing else changes.
- **Testing without keys.** The mock server in the project works because the code only depends on the interface.
- **Interview answer:** "I kept each provider behind an interface so I could compare Sarvam and Google on real calls." That's a design decision interviewers like to hear.

This lesson uses the simplest form of each service: **send a complete piece, get a complete result back**. Lesson 5 switches STT and TTS to streaming to cut latency.

---

## Part 4: STT: speech to text

### Concepts

- **Language code:** `gu-IN`, `hi-IN`, `en-IN`, or `unknown` to auto-detect. Auto-detect is handy when you don't know what the caller will speak, and the response tells you which language it found.
- **Mode:** what kind of text you get back.

| Mode | Output | Use |
|---|---|---|
| `transcribe` | Text in the language's own script (Gujarati script for Gujarati) | Default |
| `codemix` | Mixed-language speech kept natural ("Mare appointment book karvi che") | Try for callers who mix Gujarati/Hindi and English |
| `translit` | Indian language written in Roman letters | If your LLM handles Roman script better |
| `translate` | Translated to English | If you want the LLM to only ever see English |

- **Batch vs streaming:**
  - **Batch (this lesson):** after `speech_end`, upload the whole utterance; get the text back. Simple, but the caller waits for upload + processing.
  - **Streaming (Lesson 5):** send audio *while* the caller speaks; the text is nearly ready the moment they stop. Streaming also gives **partial** transcripts (may still change) before the **final** one (settled). You act on finals; partials help detect barge-in early.
- **Keyterms (later):** Saaras v4 accepts up to 50 `keyterms`, words to expect (doctor names, the clinic name, medicine names). Useful in Phase 1.

### The REST API

`POST https://api.sarvam.ai/speech-to-text`, sent as **multipart/form-data** (the same format a web form uses to upload a file):

| Field | Value |
|---|---|
| `file` | The audio (we send a WAV) |
| `model` | `saaras:v4` |
| `mode` | `transcribe` |
| `language_code` | `gu-IN` / `hi-IN` / `en-IN` / `unknown` |

The response is JSON with `transcript` and `language_code`. One request can be **at most 30 seconds** of audio, which is fine for one utterance.

### The adapter

```typescript
export class SarvamStt implements SpeechToText {
  private key = requireEnv("SARVAM_API_KEY");

  async transcribe(pcm16k: Int16Array, lang: Lang | "unknown") {
    const form = new FormData();
    const wav = new Uint8Array(wavBytes(pcm16k, 16000)); // PCM → WAV file bytes (Lesson 1)
    form.append("file", new Blob([wav], { type: "audio/wav" }), "utterance.wav");
    form.append("model", "saaras:v4");
    form.append("mode", "transcribe");     // try "codemix" for mixed-language callers
    form.append("language_code", lang);    // "unknown" = auto-detect

    const res = await fetch(`${SARVAM}/speech-to-text`, {
      method: "POST",
      headers: { "api-subscription-key": this.key }, // no Content-Type: fetch sets the multipart boundary
      body: form,
    });
    await checkOk(res, "STT");
    const json: any = await res.json();
    return { text: json.transcript as string, lang: json.language_code as string | null };
  }
}
```

Notes:
- `fetch`, `FormData` and `Blob` are built into Node 18+. No extra libraries.
- **Don't set `Content-Type` yourself** for multipart. `fetch` adds it with a random "boundary" string that separates the fields. If you set it by hand, the boundary is missing and the server can't read the upload.
- `checkOk` throws with the server's error message, so a wrong key shows `HTTP 403 …` instead of a confusing crash later.

---

## Part 5: The LLM: messages, streaming and tools

### Messages

An LLM call sends the **whole conversation so far** as a list of messages. The model has no memory between calls; the history *is* its memory.

```typescript
[
  { role: "system",    content: "You are the phone receptionist for Shree Clinic…" }, // instructions
  { role: "user",      content: "કાલે ક્લિનિક કેટલા વાગે ખુલે છે?" },                     // the caller
  { role: "assistant", content: "ક્લિનિક સવારે 10 વાગે ખુલે છે।" },                       // the bot's last reply
  { role: "user",      content: "…" },                                                  // next caller turn
]
```

### The system prompt for a voice bot

```typescript
export const SYSTEM_PROMPT = `You are the phone receptionist for Shree Clinic.
Reply in the caller's language (Gujarati, Hindi or English), in one or two short spoken sentences.
No lists, no markdown, no emojis: everything you write will be read aloud.
Use the getClinicInfo tool for timings, address or doctors. Never invent clinic details.`;
```

Every line is there for a voice reason:
- **Short sentences:** long replies mean long waits and callers can't skim speech.
- **No markdown/lists/emojis:** TTS would read "asterisk asterisk" or skip them awkwardly.
- **Never invent details:** a made-up timing sends a patient to a closed clinic.

### Streaming: getting words as they're written

Without streaming, you wait for the whole reply. With `stream: true`, the API sends the reply **piece by piece** as the model writes it, using **Server-Sent Events (SSE)**: a normal HTTP response that stays open and sends lines like:

```
data: {"choices":[{"delta":{"content":"ક્લિનિક સવારે "}}]}

data: {"choices":[{"delta":{"content":"10 વાગે ખુલે છે। "}}]}

data: [DONE]
```

Each `data:` line is one small JSON chunk; `delta.content` is the new text. `[DONE]` means finished. Reading it:

```typescript
async function* sseEvents(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of body as any as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true }); // bytes → text (keeps split Gujarati characters intact)
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {        // handle every complete line
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
}
```

Network packets don't line up with lines, so we keep a `buffer` and only handle complete lines. `{ stream: true }` matters for Gujarati and Hindi: one character takes several bytes, and a packet can split a character in half.

`async function*` makes an **async generator**: a function that hands out values one at a time with `yield`, consumed with `for await … of`. It's the natural shape for "things that arrive over time".

### Tool calling: how the LLM uses your backend

The LLM doesn't know your clinic's timings, and it must **never** write to your database directly. Instead:

1. You describe **tools** (functions) the model may ask for.
2. If the model needs data, it replies with a **tool call** instead of text: "please run `getClinicInfo` with these arguments".
3. **Your code** runs the function (with validation), and adds the result to the history.
4. You call the model again. Now it has the data and phrases the reply.

```
 history + tools ──► LLM ──► tool_call: getClinicInfo({})
                              │
        your code runs it ◄───┘
        result: {"hours": "Mon–Sat 10:00–13:00 and 17:00–20:00", …}
                              │
 history + result ──► LLM ──► "ક્લિનિક સવારે 10 વાગે ખુલે છે।"
```

A tool is described with a name, a description (the model reads it to decide when to use the tool) and a JSON Schema of its parameters:

```typescript
export const tools: Tool[] = [
  {
    type: "function",
    function: {
      name: "getClinicInfo",
      description: "Get the clinic's opening hours, address and doctor names. Use for any question about timings, location or doctors.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
];
```

In Phase 1 you'll add tools like `bookToken({ patientName, date })`. The safety rule from the guide: **the model only asks; your code validates and does the work**, inside a database transaction. That's how you guarantee no double booking, whatever the model says.

### Tool calls arrive in pieces

When streaming, a tool call also comes in fragments: first the id and name, then the arguments a few characters at a time:

```
delta.tool_calls: [{ index: 0, id: "call_1", function: { name: "getClinicInfo", arguments: "" } }]
delta.tool_calls: [{ index: 0, function: { arguments: "{" } }]
delta.tool_calls: [{ index: 0, function: { arguments: "}" } }]
```

So the adapter collects them by `index` and only hands them out when the stream ends. Also note: `arguments` is a **JSON string**, not an object. Always `JSON.parse` it, inside a `try`.

### The adapter

```typescript
export class OpenAiCompatibleLlm implements LanguageModel {
  private url = requireEnv("LLM_BASE_URL").replace(/\/$/, "") + "/chat/completions";
  private key = requireEnv("LLM_API_KEY");
  private model = requireEnv("LLM_MODEL");

  async *stream(messages: ChatMessage[], tools: Tool[], signal?: AbortSignal): AsyncIterable<LlmEvent> {
    const body: any = { model: this.model, messages, stream: true, max_tokens: 300 };
    if (tools.length) { body.tools = tools; body.tool_choice = "auto"; }
    if (this.model.startsWith("sarvam")) body.reasoning_effort = null; // thinking off = faster replies

    const res = await fetch(this.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,                                     // lets barge-in cancel the request (Lesson 5)
    });
    await checkOk(res, "LLM");

    const calls: { id: string; name: string; args: string }[] = [];

    for await (const data of sseEvents(res.body!)) {
      if (data === "[DONE]") break;
      const chunk = JSON.parse(data);
      const delta = chunk.choices?.[0]?.delta;    // the last chunk may have no choices
      if (!delta) continue;
      if (delta.content) yield { type: "token", text: delta.content };
      for (const tc of delta.tool_calls ?? []) {
        const c = (calls[tc.index ?? 0] ??= { id: "", name: "", args: "" });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
    }
    for (const c of calls) {
      if (c) yield { type: "tool_call", call: { id: c.id, type: "function", function: { name: c.name, arguments: c.args } } };
    }
    yield { type: "done" };
  }
}
```

**"OpenAI-compatible"** means the API uses the same request and response format as OpenAI's chat API, which most providers now copy (Sarvam's `/v2/chat/completions`, OpenAI, Gemini, Groq and others). One adapter works with all of them; you switch by editing `.env`.

**`reasoning_effort: null`:** Sarvam-105B "thinks" before answering by default. Thinking improves hard reasoning but adds delay, and a receptionist reply doesn't need it, so we turn it off.

**`max_tokens: 300`:** a safety cap. Spoken replies should be short anyway.

---

## Part 6: Sentence chunking: speak before the LLM finishes

The LLM writes its reply over a second or more. If you wait for the whole reply before starting TTS, the caller hears silence the entire time.

Instead, **send each sentence to TTS as soon as it's complete**. While TTS speaks sentence 1, the LLM is still writing sentence 2. This is one of the biggest latency wins in the whole pipeline.

```
LLM:  [sentence 1 written]───[sentence 2 written]───[done]
TTS:                     [synth 1]──▶ play 1   [synth 2]──▶ play 2
                         ↑ caller hears audio here, not after "done"
```

```typescript
export class SentenceSplitter {
  private buf = "";
  // . ! ? or the Devanagari/Gujarati full stop ।, then a space
  private static END = /[.!?।]["')\]]?\s/g;
  private static MIN = 12; // shorter pieces ("Dr.", "10.") are joined with what follows

  push(token: string): string[] {
    this.buf += token;
    const out: string[] = [];
    const re = SentenceSplitter.END;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(this.buf))) {
      const end = m.index + m[0].length;
      const sentence = this.buf.slice(0, end).trim();
      if (sentence.length < SentenceSplitter.MIN) continue; // too short: keep looking further on
      out.push(sentence);
      this.buf = this.buf.slice(end);
      re.lastIndex = 0;                                    // search the rest from its start
    }
    return out;
  }

  flush(): string | null {           // call when the LLM is done: whatever is left is the last sentence
    const rest = this.buf.trim();
    this.buf = "";
    return rest || null;
  }
}
```

Tested:
```
tokens:  "Hello" " there. How" " are you? " "Tamaro token" " 14 che। Aavjo" "!"
output:  "Hello there."  "How are you?"  "Tamaro token 14 che।"  "Aavjo!"
"Dr. Mehta 10.30 vage. " → one sentence, not "Dr." + "Mehta 10.30 vage."
```

Details that matter:
- **`।`** is the full stop in Hindi and Gujarati. Without it, Indian-language replies would never be split.
- **A space after the punctuation** is required, so "10.30" isn't cut at the dot.
- **`MIN = 12`** stops "Dr." from being spoken as its own sentence.
- **One splitter per LLM call.** The original guide used a module-level `spoken` counter that was never reset, so the second turn would have skipped text. Here each call gets a fresh `SentenceSplitter`.
- **`flush()` at the end:** the last sentence often has no trailing space, so it must be sent explicitly.

---

## Part 7: The turn loop

```typescript
export async function runTurn(
  history: ChatMessage[],
  llm: LanguageModel,
  say: (sentence: string) => void,
  signal?: AbortSignal,
) {
  while (true) {
    const splitter = new SentenceSplitter();
    let text = "";
    const toolCalls: ToolCall[] = [];

    for await (const ev of llm.stream(history, tools, signal)) {
      if (ev.type === "token") {
        text += ev.text;
        for (const s of splitter.push(ev.text)) say(s);   // speak each sentence as soon as it's complete
      }
      if (ev.type === "tool_call") toolCalls.push(ev.call);
    }
    const last = splitter.flush();
    if (last) say(last);

    history.push({ role: "assistant", content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
    if (toolCalls.length === 0) return;                    // normal reply: the turn is finished

    for (const call of toolCalls) {                        // the model asked for data: our code fetches it
      let args = {};
      try { args = JSON.parse(call.function.arguments || "{}"); } catch { /* bad JSON: treat as no args */ }
      const result = await callBackendTool(call.function.name, args);
      history.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
    // loop again: the model now phrases the tool result for the caller
  }
}
```

Step by step for "What are the timings?":
1. **Round 1:** the model returns no text, one tool call `getClinicInfo`.
2. We add the assistant message **with its `tool_calls`** to history (the API requires the call to appear before its result).
3. We run the tool and add `{ role: "tool", tool_call_id: "call_1", content: "{…hours…}" }`. The `tool_call_id` links the result to the call.
4. **Round 2:** the model sees the data and writes the reply; each sentence goes to `say()` as it's finished.
5. No tool calls this time → return.

`say` is a **callback**: `runTurn` doesn't know what "saying" means. In `chat.ts` it prints; in `pipeline.ts` it sends to TTS; in Lesson 5 it will stream audio to the browser. Same loop, different output.

---

## Part 8: TTS: text to speech

### Concepts

- **Voice (speaker):** Bulbul v3 has 37 voices, for example `shubh` (the default), `priya`, `ritu`, `kavya`, `rahul`, `amit`. Voices are tied to the model: a v3 voice name with another model returns an error that lists the valid names.
- **Sample rate:** ask for exactly what you need. **16000** for the browser pipeline now; **8000** for phone calls in Phase 1, so you never resample TTS output down (and avoid aliasing, Lesson 1).
- **Output format:** we ask for `wav`. A WAV header tells us the real sample rate, so we can **check** it instead of trusting it. Getting this wrong is the "chipmunk" bug.
- **Limits:** up to 2,500 characters per request (one sentence is far below that).

### The adapter

`POST https://api.sarvam.ai/text-to-speech` with JSON. The response has `audios`: a list of base64-encoded audio files.

```typescript
export class SarvamTts implements TextToSpeech {
  private key = requireEnv("SARVAM_API_KEY");

  async synthesize(text: string, lang: Lang, voice: string): Promise<Int16Array> {
    const res = await fetch(`${SARVAM}/text-to-speech`, {
      method: "POST",
      headers: { "api-subscription-key": this.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        language_code: lang,
        model: "bulbul:v3",
        speaker: voice,
        speech_sample_rate: 16000,   // match our pipeline (use 8000 for phone calls later)
        output_audio_codec: "wav",   // WAV: the header confirms the real sample rate
      }),
    });
    await checkOk(res, "TTS");
    const json: any = await res.json();
    const parts = (json.audios as string[]).map((b64) => {
      const { samples, sampleRate } = parseWav(Buffer.from(b64, "base64")); // base64 → bytes → PCM
      if (sampleRate !== 16000) throw new Error(`TTS returned ${sampleRate} Hz, expected 16000`);
      return samples;
    });
    return concat(parts);
  }
}
```

`parseWav` walks through the WAV file's chunks to find `data`, instead of assuming the header is exactly 44 bytes. Real-world WAV files often contain extra chunks (`LIST`, metadata), so "skip 44 bytes" is a common hidden bug.

---

## Part 9: Exercise 4

Unzip `lesson4-stt-llm-tts.zip`, open it in VS Code, then:

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env, then add your keys
```

**No keys yet?** Test the plumbing first: run `npm run mock` in one terminal and `npm run chat:mock` in another. The mock pretends to be Sarvam and the LLM with fixed answers.

### 4a. STT: three languages

Record three utterances with Exercise 3 (one Gujarati, one Hindi, one English), then:

```bash
npm run stt -- ../ex3/utt-1-1.wav gu-IN
npm run stt -- ../ex3/utt-1-2.wav unknown
```

Write down for each: was the text right? Did auto-detect pick the right language? How many ms did it take? Then change `mode` to `codemix` and try a mixed sentence ("Mare kale appointment book karvi che").

### 4b. TTS: pick a voice

```bash
npm run tts
```

This speaks "તમારો ટોકન નંબર 14 છે, 11:15 વાગે આવજો." with `shubh`, `priya` and `ritu` and saves `tts-<voice>.wav`. Listen to all three; try others from the list. Pick the one that sounds most like a friendly clinic receptionist, and note how it says the numbers "14" and "11:15".

### 4c. LLM: chat with a tool

```bash
npm run chat
```

Try:
- "What are the timings?" → should call `getClinicInfo` (the log shows `tool results in history: 1`) and answer from its data.
- "ક્લિનિક ક્યાં છે?" → should answer in Gujarati, using the address.
- "Hello" → should answer without any tool.
- "Is the doctor available on Sunday?" → should say it's closed, not invent anything.

Note the `first sentence after … ms` number for each.

### 4d. One full turn, timed

```bash
npm run pipeline -- ../ex3/utt-1-1.wav
```

This runs STT → LLM → TTS on one utterance, saves `reply.wav`, and prints:

```
{
  stt: '… ms',               // upload + transcribe
  llmFirstSentence: '… ms',  // from transcript to the first complete sentence
  ttsFirstAudio: '… ms',     // from that sentence to its audio
  firstAudioTotal: '… ms',   // what the caller would wait (plus endSilenceMs from VAD)
  replySeconds: '…'
}
```

**Run it 5 times and write down the numbers.** They are your "before" picture. In Lesson 5 you'll make them smaller with streaming, and the difference is exactly the kind of result to quote in interviews.

Notice in `pipeline.ts` that TTS for sentence 1 starts while the LLM is still writing sentence 2, and the audio is still stitched together in the right order because we keep the TTS promises in a list and `await Promise.all(...)` at the end.

### What I tested, and what I couldn't

I ran every script against the mock server: the STT upload format, the TTS request fields and WAV decoding, a tool call arriving in pieces, the second round with the tool result, Gujarati sentences split on `।`, the timing output, and a TypeScript type-check with no errors.

I don't have API keys, so **the real Sarvam and LLM responses are untested**. Two things to watch for on your first real run:
- **If `getClinicInfo` is never called** with Sarvam's LLM, its streaming tool-call format may differ from the standard one (Sarvam's docs don't show that part). Tell me what the chat prints and we'll adjust the adapter, or switch `.env` to another OpenAI-compatible provider to compare.
- **Any HTTP error** prints the provider's own message. 403 means the key is wrong; 400 usually names the bad field.

---

## Interview questions (with answers)

**1. Why put STT, TTS and the LLM behind interfaces?**
So the pipeline doesn't depend on a vendor. I can swap Sarvam for Google with one adapter class, compare them on real calls, and test without keys using a mock.

**2. What's the difference between partial and final STT transcripts? When do you use each?**
Partials arrive while the caller is speaking and may change; finals are settled. Act on finals; use partials to detect barge-in early or to start preparing a response.

**3. How does LLM tool calling work?**
I send tool definitions with the request. When the model needs data, it returns a tool call (name + JSON arguments) instead of text. My code validates and runs it, appends the result as a `tool` message linked by `tool_call_id`, and calls the model again to phrase the answer.

**4. How do you make sure the LLM can never double-book a token?**
The model can only *request* `bookToken`. My code validates the arguments and books inside a database transaction with a row lock and a unique constraint. The database enforces correctness, not the model.

**5. Why stream LLM tokens into TTS by sentence?**
So the caller hears the first sentence while the model is still writing the rest. Waiting for the full reply adds the whole generation time to the silence.

**6. Why not split on every `.`?**
"Dr. Mehta" and "10.30" contain dots that aren't sentence ends. I require a space after the punctuation, include `।` for Hindi/Gujarati, and merge pieces shorter than 12 characters.

**7. Why is `function.arguments` parsed inside `try`?**
It's a JSON string generated by the model and can be malformed. A bad tool call must not crash the call.

**8. What makes a good system prompt for a voice agent?**
Short spoken sentences, reply in the caller's language, no markdown/lists/emojis (they get read aloud), and use tools instead of inventing facts.

**9. Why ask TTS for 8 kHz on phone calls instead of resampling?**
Downsampling without a proper filter causes aliasing, and resampling costs CPU and time. Asking for the target rate avoids both.

**10. Why did you turn off "thinking" on the LLM?**
Reasoning adds delay before the first token, and receptionist replies don't need multi-step reasoning. Latency matters more here.

### Output-based questions

- What does the splitter return for `push("Aavjo")`? → **`[]`** (no sentence end yet; `flush()` later returns "Aavjo")
- What's wrong with `headers: { "Content-Type": "multipart/form-data" }` on the STT request? → **No boundary**, so the server can't separate the fields. Let `fetch` set it.
- A tool call's arguments arrive as `"{\"da"`, `"te\":\"kal"`, `"e\"}"`. What do you parse? → **The joined string** `{"date":"kale"}`, only after the stream ends
- TTS returns a WAV whose header says 22050 Hz, but you play it as 16000. What do you hear? → **Slower and deeper** (and longer)
- History after one tool round: how many messages for system + "What are the timings?" + answer? → **5**: system, user, assistant (tool call), tool (result), assistant (answer)

---

## Cheat sheet

| Fact | Value |
|---|---|
| STT | Sarvam `saaras:v4`, `POST /speech-to-text`, multipart, ≤ 30 s per request |
| STT languages | `gu-IN`, `hi-IN`, `en-IN`, `unknown` (auto-detect) |
| STT modes | `transcribe`, `codemix`, `translit`, `translate`, `verbatim` |
| TTS | Sarvam `bulbul:v3`, `POST /text-to-speech`, JSON, ≤ 2,500 chars; `audios` = base64 |
| TTS settings | `speaker` (e.g. shubh, priya, ritu), `speech_sample_rate` 16000 (8000 for phone), `output_audio_codec` wav |
| Sarvam auth | Header `api-subscription-key` |
| LLM | OpenAI-compatible `POST …/chat/completions`, `stream: true`, `Authorization: Bearer` |
| Sarvam LLM | `https://api.sarvam.ai/v2`, `sarvam-105b`, `reasoning_effort: null` for speed |
| Keys | In `.env`, never in code or Git; load with `tsx --env-file=.env` |
| SSE | Lines `data: {…}`, ends with `data: [DONE]`; buffer until a full line |
| Tool loop | model → tool_call → your code runs it → `role: "tool"` + `tool_call_id` → model again |
| Tool args | JSON **string**; parse in `try`, validate |
| Safety | Model asks, code validates and writes (transaction + lock + unique constraint) |
| Sentence split | `. ! ? ।` + space; min 12 chars; one splitter per LLM call; `flush()` at end |
| Biggest win here | Speak sentence 1 while the LLM writes sentence 2 |
| Measure | stt, llmFirstSentence, ttsFirstAudio, firstAudioTotal (+ VAD's endSilenceMs) |

---

**Next: Lesson 5**, the conversation loop, barge-in and latency (guide sections 7–8): putting it all together into the live **echo bot** in the browser, with streaming STT and TTS, interruption, and a latency log on every turn.
