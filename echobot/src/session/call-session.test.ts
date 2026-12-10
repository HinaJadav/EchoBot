import fs from "node:fs";
import type { InferenceSession } from "onnxruntime-node";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { FRAME_BYTES } from "../audio/pcm.js";
import type {
  LanguageModel,
  SpeechToText,
  StreamingSpeechToText,
  StreamingTextToSpeech,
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
// VAD (measured): utterance 1 = 0.22-1.95 s, speech_end at frame 126; utterance 2
// is a 0.3 s burst starting at frame ~140.
const UTTERANCE_1_END = 135; // frames: utterance 1 + its speech_end, not utterance 2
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
// Streams its whole text as one piece, like a real stream with a single chunk.
const echoLlm: LanguageModel = {
  chat: async (messages, _tools, onText) => {
    const last = messages[messages.length - 1];
    const text = `${messages.length}: ${last.content}`;
    onText(text);
    return { text: text, toolCalls: [] };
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
  const { sent } = await runCallWithSession(stt, llm, tts);
  return sent;
}

async function runCallWithSession(
  stt: SpeechToText,
  llm: LanguageModel = echoLlm,
  tts: TextToSpeech = fakeTts,
  ttsStream: StreamingTextToSpeech | null = null,
  sttStream: StreamingSpeechToText | null = null,
): Promise<{ sent: Sent[]; session: CallSession }> {
  const sent: Sent[] = [];
  const session = new CallSession(900, {
    vadModel: model,
    turnOptions: DEFAULT_TURN_OPTIONS,
    vadDebug: false,
    stt: stt,
    sttStream: sttStream,
    llm: llm,
    tts: tts,
    ttsStream: ttsStream,
    send: (msg) => sent.push(msg as Sent),
    sendAudio: (pcm) => sent.push({ type: "audio", samples: pcm.length }),
  });
  // A polite caller: says utterance 1, waits for the whole reply, then goes on.
  // (All at once, utterance 2 would arrive while the bot speaks = barge-in.)
  const frames = callFrames();
  for (const frame of frames.slice(0, UTTERANCE_1_END)) {
    session.onAudio(frame);
  }
  await session.settled();
  for (const frame of frames.slice(UTTERANCE_1_END)) {
    session.onAudio(frame);
  }
  await session.settled();
  return { sent: sent, session: session };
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
      .filter((t) => !t.startsWith("speech") && t !== "state");
    // latency only for turn 2: turn 1 (sorry only) is not counted.
    expect(types).toEqual([
      "error",
      "audio",
      "transcript",
      "reply",
      "audio",
      "latency",
    ]);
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
      chat: async (messages, _tools, onText) => {
        calls += 1;
        if (calls === 1) {
          throw new Error("LLM failed: HTTP 429 rate limit");
        }
        onText(`${messages.length}`);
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
    const turn1 = sent
      .filter((m) => !m.type.startsWith("speech") && m.type !== "state")
      .slice(0, 3);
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

describe("CallSession states and frame queue", () => {
  it("moves listening → thinking → speaking → listening on each turn", async () => {
    const stt: SpeechToText = {
      transcribe: async () => ({ text: "hi", lang: "en-IN" }),
    };
    const sent = await runCall(stt);
    const states = sent.filter((m) => m.type === "state").map((m) => m.state);
    expect(states).toEqual([
      "thinking",
      "speaking",
      "listening",
      "thinking",
      "speaking",
      "listening",
    ]);
  });

  it("goes thinking → listening when there is nothing to say", async () => {
    const stt: SpeechToText = {
      transcribe: async () => ({ text: "", lang: "en-IN" }), // noise
    };
    const sent = await runCall(stt);
    const states = sent.filter((m) => m.type === "state").map((m) => m.state);
    expect(states).toEqual(["thinking", "listening", "thinking", "listening"]);
  });

  it("loses no frames while a slow turn is running", async () => {
    // STT takes 300 ms: frames keep arriving meanwhile and must all reach VAD.
    const slowStt: SpeechToText = {
      transcribe: async () => {
        await new Promise((done) => setTimeout(done, 300));
        return { text: "slow", lang: "en-IN" };
      },
    };
    const { sent, session } = await runCallWithSession(slowStt);
    const counts = session.frameCounts;
    expect(counts.in).toBe(callFrames().length);
    expect(counts.done).toBe(counts.in);
    expect(sent.filter((m) => m.type === "reply").length).toBe(2);
  });
});

describe("CallSession streaming reply", () => {
  it("speaks sentence 1 before the LLM has finished", async () => {
    const stt: SpeechToText = {
      transcribe: async () => ({ text: "hours?", lang: "en-IN" }),
    };
    const events: string[] = [];
    // Sentence 1, then a 200 ms pause (the model still "thinking"), then sentence 2.
    const slowLlm: LanguageModel = {
      chat: async (_messages, _tools, onText) => {
        onText("We are open from ten. ");
        await new Promise((done) => setTimeout(done, 200));
        onText("See you soon, bye!");
        events.push("llm done");
        return {
          text: "We are open from ten. See you soon, bye!",
          toolCalls: [],
        };
      },
    };
    const recordingTts: TextToSpeech = {
      synthesize: async (text) => {
        events.push(`tts: ${text}`);
        return new Int16Array(text.length);
      },
    };
    await runCall(stt, slowLlm, recordingTts);
    expect(events.slice(0, 3)).toEqual([
      "tts: We are open from ten.",
      "llm done",
      "tts: See you soon, bye!",
    ]);
  });
});

describe("CallSession streaming TTS", () => {
  const stt: SpeechToText = {
    transcribe: async () => ({ text: "hi", lang: "en-IN" }),
  };

  it("sends each audio chunk as it arrives", async () => {
    const chunked: StreamingTextToSpeech = {
      stream: async (text, _lang, onAudio) => {
        onAudio(new Int16Array(2));
        onAudio(new Int16Array(3));
      },
    };
    const { sent } = await runCallWithSession(stt, echoLlm, fakeTts, chunked);
    const audio = sent.filter((m) => m.type === "audio").map((m) => m.samples);
    expect(audio).toEqual([2, 3, 2, 3]); // 2 chunks per turn, 2 turns
  });

  it("falls back to REST when the stream fails before any audio", async () => {
    const broken: StreamingTextToSpeech = {
      stream: async () => {
        throw new Error("Unexpected server response: 403");
      },
    };
    const { sent } = await runCallWithSession(stt, echoLlm, fakeTts, broken);
    const audio = sent.filter((m) => m.type === "audio").map((m) => m.samples);
    expect(audio).toEqual(["2: hi".length, "4: hi".length]); // REST fakeTts
    expect(sent.filter((m) => m.type === "error")).toEqual([]);
  });

  it("does not repeat a half-played sentence: reports a TTS error instead", async () => {
    const dies: StreamingTextToSpeech = {
      stream: async (_text, _lang, onAudio) => {
        onAudio(new Int16Array(2));
        throw new Error('TTS stream closed before "final"');
      },
    };
    const { sent } = await runCallWithSession(stt, echoLlm, fakeTts, dies);
    const audio = sent.filter((m) => m.type === "audio").map((m) => m.samples);
    expect(audio).toEqual([2, 2]); // only the half that played, no REST repeat
    expect(sent.filter((m) => m.type === "error").length).toBe(2);
  });
});

describe("CallSession streaming STT", () => {
  // REST fake: says how many samples it got.
  const countingRest: SpeechToText = {
    transcribe: async (pcm) => ({ text: `${pcm.length}`, lang: "en-IN" }),
  };
  const transcripts = (sent: Sent[]) =>
    sent.filter((m) => m.type === "transcript").map((m) => m.text);

  it("streams exactly the utterance audio REST would get (pre-roll included)", async () => {
    const restOnly = transcripts(await runCall(countingRest));
    // Stream fake: adds up every sample sent, answers with the total at finish().
    const counting: StreamingSpeechToText = {
      open: () => {
        let total = 0;
        return {
          send: (pcm) => {
            total += pcm.length;
          },
          finish: async () => ({ text: `${total}`, lang: "en-IN" }),
          close: () => {},
        };
      },
    };
    const restNeverCalled: SpeechToText = {
      transcribe: async () => {
        throw new Error("REST must not be used");
      },
    };
    const { sent } = await runCallWithSession(
      restNeverCalled,
      echoLlm,
      fakeTts,
      null,
      counting,
    );
    expect(transcripts(sent)).toEqual(restOnly);
  });

  it("falls back to REST when the stream fails, with no error for the caller", async () => {
    const broken: StreamingSpeechToText = {
      open: () => ({
        send: () => {},
        finish: async () => {
          throw new Error("STT stream failed: internal_error");
        },
        close: () => {},
      }),
    };
    const { sent } = await runCallWithSession(
      countingRest,
      echoLlm,
      fakeTts,
      null,
      broken,
    );
    expect(transcripts(sent).length).toBe(2);
    expect(sent.filter((m) => m.type === "error")).toEqual([]);
  });
});

// Polls until check() is true (the session works in the background).
async function waitUntil(check: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) {
      return;
    }
    await sleep(10);
  }
  throw new Error("waitUntil: timed out after 3 s");
}

describe("CallSession barge-in", () => {
  it("stops LLM, TTS and playback; history keeps only what the caller heard", async () => {
    let turn = 0;
    const stt: SpeechToText = {
      transcribe: async () => {
        turn += 1;
        return { text: `question ${turn}`, lang: "en-IN" };
      },
    };
    const seen: string[][] = []; // what the LLM got, per request
    let llmAborted = false;
    const llm: LanguageModel = {
      chat: async (messages, _tools, onText, signal) => {
        seen.push(messages.map((m) => String(m.content)));
        if (seen.length > 1) {
          onText("ok");
          return { text: "ok", toolCalls: [] };
        }
        onText("We open at ten. ");
        try {
          await sleep(2000, undefined, { signal: signal }); // still "thinking"
        } catch (err) {
          llmAborted = true;
          throw err;
        }
        onText("We close at eight.");
        return { text: "We open at ten. We close at eight.", toolCalls: [] };
      },
    };
    const spoken: string[] = [];
    const oneSecondTts: TextToSpeech = {
      synthesize: async (text) => {
        spoken.push(text);
        return new Int16Array(16000); // 1 s per sentence
      },
    };
    const sent: Sent[] = [];
    const session = new CallSession(901, {
      vadModel: model,
      turnOptions: DEFAULT_TURN_OPTIONS,
      vadDebug: false,
      stt: stt,
      sttStream: null,
      llm: llm,
      tts: oneSecondTts,
      ttsStream: null,
      send: (msg) => sent.push(msg as Sent),
      sendAudio: (pcm) => sent.push({ type: "audio", samples: pcm.length }),
    });
    const frames = callFrames();
    for (const frame of frames.slice(0, UTTERANCE_1_END)) {
      session.onAudio(frame);
    }
    // Bot starts "We open at ten." (1 s). After ~0.6 s the caller talks over it.
    await waitUntil(() => sent.some((m) => m.state === "speaking"));
    await sleep(600);
    for (const frame of frames.slice(0, UTTERANCE_1_END)) {
      session.onAudio(frame);
    }
    await session.settled();

    // 1. LLM stopped mid-reply, sentence 2 never went to TTS.
    expect(llmAborted).toBe(true);
    expect(spoken).toEqual(["We open at ten.", "ok"]);
    // 2. Browser told to drop its queue, and no audio of turn 1 after that.
    const clearAt = sent.findIndex((m) => m.type === "clear");
    expect(clearAt).toBeGreaterThan(-1);
    const nextTranscript = sent.findIndex(
      (m, i) => i > clearAt && m.type === "transcript",
    );
    const between = sent.slice(clearAt, nextTranscript);
    expect(between.filter((m) => m.type === "audio")).toEqual([]);
    // 3. ~60% of "We open at ten." played → 2 of its 4 words heard.
    expect(sent.find((m) => m.type === "interrupted")?.heard).toBe("We open");
    // 4. Turn 2's LLM sees the cut reply, not the full one.
    expect(seen[1].slice(1)).toEqual(["question 1", "We open", "question 2"]);
    expect(sent.filter((m) => m.type === "error")).toEqual([]);
  });

  it("also stops when the caller was already mid-sentence as the bot began", async () => {
    let turn = 0;
    const stt: SpeechToText = {
      transcribe: async () => {
        turn += 1;
        return { text: `question ${turn}`, lang: "en-IN" };
      },
    };
    const slowLlm: LanguageModel = {
      chat: async (_messages, _tools, onText) => {
        await sleep(300); // thinking: the caller starts talking during this
        onText("Sure.");
        return { text: "Sure.", toolCalls: [] };
      },
    };
    const sent: Sent[] = [];
    const session = new CallSession(902, {
      vadModel: model,
      turnOptions: DEFAULT_TURN_OPTIONS,
      vadDebug: false,
      stt: stt,
      sttStream: null,
      llm: slowLlm,
      tts: { synthesize: async () => new Int16Array(32000) }, // 2 s
      ttsStream: null,
      send: (msg) => sent.push(msg as Sent),
      sendAudio: (pcm) => sent.push({ type: "audio", samples: pcm.length }),
    });
    const frames = callFrames();
    for (const frame of frames.slice(0, UTTERANCE_1_END)) {
      session.onAudio(frame);
    }
    await waitUntil(() => sent.some((m) => m.state === "thinking"));
    // Caller starts again (speech_start while the bot is only thinking)...
    for (const frame of frames.slice(0, 40)) {
      session.onAudio(frame);
    }
    // ...and is still talking when the bot's audio starts.
    await waitUntil(() => sent.some((m) => m.state === "speaking"));
    for (const frame of frames.slice(40, UTTERANCE_1_END)) {
      session.onAudio(frame);
    }
    await session.settled();
    const types = sent.map((m) => m.type);
    expect(types.indexOf("clear")).toBeGreaterThan(-1);
    // Only one speech_start in the second batch: the barge-in came without a new one.
    expect(types.filter((t) => t === "speech_start").length).toBe(2);
  });

  it("a short burst (the fixture's 0.3 s sound) over the bot does not stop it", async () => {
    let n = 0;
    // Turn 1 "hello"; turn 2 is the burst: STT finds no words in it.
    const sttCough: SpeechToText = {
      transcribe: async () => {
        n += 1;
        return { text: n === 1 ? "hello" : "", lang: "en-IN" };
      },
    };
    const sent: Sent[] = [];
    const session = new CallSession(903, {
      vadModel: model,
      turnOptions: DEFAULT_TURN_OPTIONS,
      vadDebug: false,
      stt: sttCough,
      sttStream: null,
      llm: echoLlm,
      tts: { synthesize: async () => new Int16Array(24000) }, // 1.5 s
      ttsStream: null,
      send: (msg) => sent.push(msg as Sent),
      sendAudio: (pcm) => sent.push({ type: "audio", samples: pcm.length }),
    });
    const frames = callFrames();
    for (const frame of frames.slice(0, UTTERANCE_1_END)) {
      session.onAudio(frame);
    }
    await waitUntil(() => sent.some((m) => m.state === "speaking"));
    // The burst + 1 s of silence, while the bot is still speaking.
    for (const frame of frames.slice(UTTERANCE_1_END)) {
      session.onAudio(frame);
    }
    await session.settled();
    const types = sent.map((m) => m.type);
    expect(types.filter((t) => t === "speech_start").length).toBe(2); // VAD heard it
    expect(types).not.toContain("clear"); // but the bot kept talking
    expect(types).not.toContain("interrupted");
  });
});

describe("CallSession latency (step 16)", () => {
  it("logs each step per turn, skips a turn with no audio, prints the table on close", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((text: string) => {
      lines.push(text);
    });
    let sent: Sent[];
    let n = 0;
    const stt: SpeechToText = {
      transcribe: async () => {
        n += 1;
        if (n === 1) {
          throw new Error("STT failed: HTTP 503 overloaded");
        }
        await sleep(60); // a slow STT must show up as the stt step
        return { text: "second works", lang: "en-IN" };
      },
    };
    try {
      const result = await runCallWithSession(stt);
      sent = result.sent;
      const session = result.session;
      session.onClose();
      await waitUntil(() => lines.some((l) => l.includes("latency over")));
    } finally {
      spy.mockRestore();
    }
    // Turn 1 only had the sorry line: no transcript, so it is not a real reply time.
    expect(lines).toContain(
      "[call 900] turn 1: latency not counted (no audio reached the caller)",
    );
    const turn2 = lines.find((l) => l.includes("turn 2: latency endSilence"));
    expect(turn2).toBeDefined();
    // 600 ms of silence = 19 VAD chunks of 32 ms.
    expect(turn2).toContain("endSilence 608");
    const stt2 = Number(/stt (\d+)/.exec(turn2 ?? "")?.[1]);
    expect(stt2).toBeGreaterThanOrEqual(60);
    expect(lines).toContain("[call 900] latency over 1 turns (ms):");
    // Step 18: the browser gets the counted turn only, with every step.
    const latency = sent.filter((m) => m.type === "latency");
    expect(latency.length).toBe(1);
    expect(latency[0]).toMatchObject({ turn: 2, endSilence: 608 });
    expect(Number(latency[0].wait)).toBeLessThan(50); // turn 1 was already done
    expect(Number(latency[0].stt)).toBeGreaterThanOrEqual(60);
  });
});

describe("CallSession barge-in on short words", () => {
  // Real call: "Stop." over the bot was 192 ms voiced, under the 500 ms VAD rule.
  async function burstOverBot(burstText: string): Promise<Sent[]> {
    let n = 0;
    const stt: SpeechToText = {
      transcribe: async () => {
        n += 1;
        return { text: n === 1 ? "hello" : burstText, lang: "en-IN" };
      },
    };
    const sent: Sent[] = [];
    const session = new CallSession(904, {
      vadModel: model,
      turnOptions: DEFAULT_TURN_OPTIONS,
      vadDebug: false,
      stt: stt,
      sttStream: null,
      llm: echoLlm,
      tts: { synthesize: async () => new Int16Array(32000) }, // 2 s: still talking
      ttsStream: null,
      send: (msg) => sent.push(msg as Sent),
      sendAudio: (pcm) => sent.push({ type: "audio", samples: pcm.length }),
    });
    const frames = callFrames();
    for (const frame of frames.slice(0, UTTERANCE_1_END)) {
      session.onAudio(frame);
    }
    await waitUntil(() => sent.some((m) => m.state === "speaking"));
    // The fixture's 0.3 s burst + 1 s of silence, over the bot.
    for (const frame of frames.slice(UTTERANCE_1_END)) {
      session.onAudio(frame);
    }
    await session.settled();
    return sent;
  }

  it("a short real word over the bot stops it", async () => {
    const sent = await burstOverBot("Stop.");
    expect(sent.map((m) => m.type)).toContain("clear");
    // The word is still a turn: the LLM answers it after the stop.
    const replies = sent.filter((m) => m.type === "reply").map((m) => m.text);
    expect(replies[replies.length - 1]).toContain("Stop.");
  });

  it("the same burst with no words (cough) does not stop it", async () => {
    const sent = await burstOverBot("");
    expect(sent.map((m) => m.type)).not.toContain("clear");
  });
});

describe("CallSession demo guard (step 19)", () => {
  it("MAX_TURNS: the utterance over the limit ends the call and never reaches STT", async () => {
    let sttCalls = 0;
    const stt: SpeechToText = {
      transcribe: async () => {
        sttCalls += 1;
        return { text: "hello", lang: "en-IN" };
      },
    };
    const ended: string[] = [];
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((text: string) => {
      lines.push(text);
    });
    const session = new CallSession(905, {
      vadModel: model,
      turnOptions: DEFAULT_TURN_OPTIONS,
      vadDebug: false,
      stt: stt,
      sttStream: null,
      llm: echoLlm,
      tts: fakeTts,
      ttsStream: null,
      send: () => {},
      sendAudio: () => {},
      maxTurns: 1,
      saveRecordings: false,
      endCall: (reason) => ended.push(reason),
    });
    try {
      // Polite caller, two utterances (as in runCallWithSession).
      const frames = callFrames();
      for (const frame of frames.slice(0, UTTERANCE_1_END)) {
        session.onAudio(frame);
      }
      await session.settled();
      for (const frame of frames.slice(UTTERANCE_1_END)) {
        session.onAudio(frame);
      }
      await session.settled();
    } finally {
      spy.mockRestore();
    }
    expect(sttCalls).toBe(1); // utterance 2 cost nothing
    expect(ended).toEqual(["turns"]);
    // SAVE_RECORDINGS=0: no utt-/reply- WAV written for this call.
    expect(lines.some((l) => l.includes("saved recordings/"))).toBe(false);
  });
});
