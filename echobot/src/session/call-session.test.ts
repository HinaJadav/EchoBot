import fs from "node:fs";
import type { InferenceSession } from "onnxruntime-node";
import { beforeAll, describe, expect, it } from "vitest";
import { FRAME_BYTES } from "../audio/pcm.js";
import type {
  LanguageModel,
  SpeechToText,
  TextToSpeech,
} from "../providers/providers.js";
import { loadSileroModel } from "../vad/silero.js";
import { DEFAULT_TURN_OPTIONS } from "../vad/turn-detector.js";
import { CallSession } from "./call-session.js";

// Real Silero + real audio, fake providers: tests the session's wiring, not the APIs.
let model: InferenceSession;
beforeAll(async () => {
  model = await loadSileroModel("models/silero_vad.onnx");
});

// test-data/speech-3s.wav (speech, pause, speech) + 1 s of silence so the last turn ends.
function callFrames(): Buffer[] {
  const wav = fs.readFileSync("test-data/speech-3s.wav");
  const pcm = Buffer.concat([wav.subarray(44), Buffer.alloc(32000)]);
  const frames: Buffer[] = [];
  for (let i = 0; i + FRAME_BYTES <= pcm.length; i += FRAME_BYTES) {
    frames.push(pcm.subarray(i, i + FRAME_BYTES));
  }
  return frames;
}

type Sent = { type: string; [key: string]: unknown };

// Echoes the last user message, and says how many messages it got (shows history grows).
const echoLlm: LanguageModel = {
  chat: async (messages) => {
    const last = messages[messages.length - 1];
    return { text: `${messages.length}: ${last.content}`, toolCalls: [] };
  },
};

// 1 sample per character, so a test can tell which text was spoken.
const fakeTts: TextToSpeech = {
  synthesize: async (text) => new Int16Array(text.length),
};

async function runCall(
  stt: SpeechToText,
  llm: LanguageModel = echoLlm,
  tts: TextToSpeech = fakeTts,
): Promise<Sent[]> {
  const sent: Sent[] = [];
  const session = new CallSession(900, {
    vadModel: model,
    turnOptions: DEFAULT_TURN_OPTIONS,
    vadDebug: false,
    stt: stt,
    llm: llm,
    tts: tts,
    send: (msg) => sent.push(msg as Sent),
    sendAudio: (pcm) => sent.push({ type: "audio", samples: pcm.length }),
  });
  for (const frame of callFrames()) {
    session.onAudio(frame);
  }
  await session.settled();
  return sent;
}

describe("CallSession turns", () => {
  it("sends one transcript per utterance, in order", async () => {
    let n = 0;
    const stt: SpeechToText = {
      transcribe: async (pcm) => {
        n += 1;
        return { text: `sentence ${n} (${pcm.length} samples)`, lang: "en-IN" };
      },
    };
    const sent = await runCall(stt);
    const transcripts = sent.filter((m) => m.type === "transcript");
    expect(transcripts.length).toBe(2);
    expect(transcripts[0].text).toMatch(/^sentence 1 /);
    expect(transcripts[1].text).toMatch(/^sentence 2 /);
  });

  it("an STT error is reported, the caller hears sorry, the next turn still runs", async () => {
    let n = 0;
    const stt: SpeechToText = {
      transcribe: async () => {
        n += 1;
        if (n === 1) {
          throw new Error("STT failed: HTTP 503 overloaded");
        }
        return { text: "second works", lang: "en-IN" };
      },
    };
    const sent = await runCall(stt);
    const types = sent
      .map((m) => m.type)
      .filter((t) => !t.startsWith("speech"));
    expect(types).toEqual(["error", "audio", "transcript", "reply", "audio"]);
    expect(sent.find((m) => m.type === "error")?.stage).toBe("stt");
    // The first audio is the English sorry line (1 sample per character).
    expect(sent.find((m) => m.type === "audio")?.samples).toBe(
      "Sorry, I didn't get that. Could you say it again?".length,
    );
  });

  it("replies to each transcript, with the history growing per turn", async () => {
    const stt: SpeechToText = {
      transcribe: async () => ({ text: "hello", lang: "en-IN" }),
    };
    const sent = await runCall(stt);
    const replies = sent.filter((m) => m.type === "reply").map((m) => m.text);
    // system + user = 2; then + assistant + user = 4.
    expect(replies).toEqual(["2: hello", "4: hello"]);
  });

  it("an LLM error is reported and leaves no unanswered user message", async () => {
    const stt: SpeechToText = {
      transcribe: async () => ({ text: "hello", lang: "en-IN" }),
    };
    let calls = 0;
    const flaky: LanguageModel = {
      chat: async (messages) => {
        calls += 1;
        if (calls === 1) {
          throw new Error("LLM failed: HTTP 429 rate limit");
        }
        return { text: `${messages.length}`, toolCalls: [] };
      },
    };
    const sent = await runCall(stt, flaky);
    expect(sent.find((m) => m.type === "error")?.stage).toBe("llm");
    // Turn 2 sees system + its own user message = 2, not 3 (turn 1's user was dropped).
    expect(sent.find((m) => m.type === "reply")?.text).toBe("2");
  });

  it("speaks each reply: transcript → reply → audio of that reply", async () => {
    const stt: SpeechToText = {
      transcribe: async () => ({ text: "hi", lang: "en-IN" }),
    };
    const sent = await runCall(stt);
    const turn1 = sent.filter((m) => !m.type.startsWith("speech")).slice(0, 3);
    expect(turn1).toEqual([
      { type: "transcript", text: "hi", lang: "en-IN" },
      { type: "reply", text: "2: hi" },
      { type: "audio", samples: "2: hi".length },
    ]);
  });

  it("a TTS error is reported once, with no sorry attempt (TTS is what failed)", async () => {
    const stt: SpeechToText = {
      transcribe: async () => ({ text: "hi", lang: "en-IN" }),
    };
    let ttsCalls = 0;
    const brokenTts: TextToSpeech = {
      synthesize: async () => {
        ttsCalls += 1;
        throw new Error("TTS failed: HTTP 500");
      },
    };
    const sent = await runCall(stt, echoLlm, brokenTts);
    expect(sent.filter((m) => m.type === "error").length).toBe(2); // one per turn
    expect(ttsCalls).toBe(2); // the reply only, never a sorry line
    expect(sent.filter((m) => m.type === "reply").length).toBe(2); // text still shown
  });
});
