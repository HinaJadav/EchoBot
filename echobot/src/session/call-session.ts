import fs from "node:fs/promises";
import path from "node:path";
import type { InferenceSession } from "onnxruntime-node";
import { bufferToInt16, FRAME_BYTES, SAMPLE_RATE } from "../audio/pcm.js";
import { encodeWav } from "../audio/wav.js";
import { parseMessage } from "../protocol/messages.js";
import { askLlm } from "../llm/ask.js";
import { SYSTEM_PROMPT } from "../llm/prompt.js";
import { errorText } from "../providers/http.js";
import type {
  ChatMessage,
  Lang,
  LanguageModel,
  SpeechToText,
  TextToSpeech,
} from "../providers/providers.js";
import { rms } from "../vad/energy.js";
import { Rechunker } from "../vad/rechunker.js";
import { SileroVad, VAD_CHUNK, VAD_CHUNK_MS } from "../vad/silero.js";
import { TurnDetector, type TurnOptions } from "../vad/turn-detector.js";
import { UtteranceCollector } from "../vad/utterance.js";

const RECORDINGS_DIR = "recordings";
const PRE_ROLL_MS = 300; // audio kept from before the speech was confirmed
const DEFAULT_LANG: Lang = "en-IN"; // when STT can't tell us the caller's language

// Said when STT or the LLM fails, so the caller is never left in silence.
const SORRY: Record<Lang, string> = {
  "en-IN": "Sorry, I didn't get that. Could you say it again?",
  "hi-IN": "माफ़ कीजिए, मैं समझ नहीं पाया। क्या आप फिर से कहेंगे?",
  "gu-IN": "માફ કરશો, હું સમજી શક્યો નહીં. ફરીથી કહેશો?",
};

// What a session needs from outside. Passed in, so the session never reaches for globals.
export type SessionDeps = {
  vadModel: InferenceSession; // loaded once by the server, shared read-only
  turnOptions: TurnOptions;
  vadDebug: boolean;
  send: (msg: object) => void; // JSON message to this call's browser
  stt: SpeechToText; // shared adapter; holds no per-call data
  llm: LanguageModel;
  tts: TextToSpeech;
  sendAudio: (pcm: Int16Array) => void; // binary message: bot speech, PCM16 16 kHz
};

// One WebSocket = one CallSession. All per-call data lives here, never in globals.
export class CallSession {
  private readonly callId: number;
  private readonly deps: SessionDeps;
  private frames: Int16Array[] = []; // the whole call, for out-N.wav
  private readonly rechunker = new Rechunker(VAD_CHUNK);
  private readonly vad: SileroVad; // this call's own VAD memory
  private readonly detector: TurnDetector;
  private readonly utterance: UtteranceCollector;
  private utteranceCount = 0;
  // Promise queue: each frame's work starts only after the previous frame's work is done,
  // so chunks reach Silero (which has memory) in the order they were spoken.
  private queue: Promise<void> = Promise.resolve();
  // Second queue, for turns (STT → LLM → TTS). Separate, so a slow API call never
  // holds up VAD; chained, so two quick sentences are answered in the order spoken.
  private turns: Promise<void> = Promise.resolve();
  // This call's conversation. Per call: a global history would mix two callers' words.
  private readonly history: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
  ];

  constructor(callId: number, deps: SessionDeps) {
    this.callId = callId;
    this.deps = deps;
    this.vad = new SileroVad(deps.vadModel);
    this.detector = new TurnDetector(deps.turnOptions);
    const preRollMs = deps.turnOptions.minSpeechMs + PRE_ROLL_MS;
    this.utterance = new UtteranceCollector(
      Math.ceil(preRollMs / VAD_CHUNK_MS),
    );
    this.log("connected");
  }

  onAudio(buf: Buffer): void {
    if (buf.length !== FRAME_BYTES) {
      this.log(
        `bad frame: ${buf.length} bytes, expected ${FRAME_BYTES}, ignored`,
      );
      return;
    }
    const frame = bufferToInt16(buf);
    this.frames.push(frame);
    this.queue = this.queue
      .then(() => this.processFrame(frame))
      .catch((err) =>
        this.log(`VAD error, frame skipped: ${(err as Error).message}`),
      );
  }

  onText(text: string): void {
    const msg = parseMessage(text);
    if (msg === null) {
      this.log(`bad message, ignored: ${text}`);
      return;
    }
    if (msg.type === "stop") {
      void this.finish();
      return;
    }
    this.log(`got ${msg.type}`);
  }

  // Resolves when every frame so far is through VAD and every turn it started is done.
  // VAD first: finishing a frame can queue a new turn.
  async settled(): Promise<void> {
    await this.queue;
    await this.turns;
  }

  onClose(): void {
    this.log("closed");
    void this.finish();
  }

  private async processFrame(frame: Int16Array): Promise<void> {
    for (const chunk of this.rechunker.push(frame)) {
      const prob = await this.vad.probability(chunk);
      if (this.deps.vadDebug) {
        this.log(`prob ${prob.toFixed(2)}  rms ${Math.round(rms(chunk))}`);
      }
      this.utterance.add(chunk);
      const event = this.detector.update(prob, VAD_CHUNK_MS);
      if (event === "speech_start") {
        this.utterance.start();
        this.log("speech_start");
        this.deps.send({ type: "speech_start" });
      } else if (event === "speech_end") {
        this.endUtterance();
      }
    }
  }

  private endUtterance(): void {
    this.deps.send({ type: "speech_end" });
    const samples = this.utterance.end();
    this.utteranceCount += 1;
    this.log(`speech_end (${(samples.length / SAMPLE_RATE).toFixed(2)} s)`);
    void this.writeWav(
      `utt-${this.callId}-${this.utteranceCount}.wav`,
      samples,
    );
    const turnNumber = this.utteranceCount;
    this.turns = this.turns.then(() => this.runTurn(turnNumber, samples));
  }

  // One turn. Never throws: a provider error is logged and reported, and the call goes on.
  private async runTurn(
    turnNumber: number,
    samples: Int16Array,
  ): Promise<void> {
    let heard;
    try {
      heard = await this.deps.stt.transcribe(samples);
    } catch (err) {
      await this.turnFailed(turnNumber, "stt", err, DEFAULT_LANG);
      return;
    }
    const lang = heard.lang ?? DEFAULT_LANG;
    if (heard.text === "") {
      // A cough or noise that VAD let through: nothing to answer.
      this.log(`turn ${turnNumber}: STT heard nothing, skipped`);
      return;
    }
    this.log(`turn ${turnNumber}: heard "${heard.text}" (${heard.lang})`);
    this.deps.send({ type: "transcript", text: heard.text, lang: heard.lang });

    const historyBefore = this.history.length;
    this.history.push({ role: "user", content: heard.text });
    let replyText;
    try {
      replyText = await askLlm(this.deps.llm, this.history);
    } catch (err) {
      // Undo this turn (user message + any half-done tool rounds): an unanswered
      // user message or tool call breaks the next request.
      this.history.length = historyBefore;
      await this.turnFailed(turnNumber, "llm", err, lang);
      return;
    }
    this.log(`turn ${turnNumber}: reply "${replyText}"`);
    this.deps.send({ type: "reply", text: replyText });
    if (replyText === "") {
      return; // nothing to say (TTS rejects empty text)
    }
    try {
      await this.speak(turnNumber, replyText, lang);
    } catch (err) {
      // The reply is already on screen; we just can't say it. Log and go on.
      await this.turnFailed(turnNumber, "tts", err, lang);
    }
  }

  // TTS → browser. Also saves reply-N-K.wav: listen to exactly what was sent.
  private async speak(turnNumber: number, text: string, lang: Lang) {
    const pcm = await this.deps.tts.synthesize(text, lang);
    this.deps.sendAudio(pcm);
    this.log(
      `turn ${turnNumber}: spoke ${(pcm.length / SAMPLE_RATE).toFixed(2)} s`,
    );
    void this.writeWav(`reply-${this.callId}-${turnNumber}.wav`, pcm);
  }

  // Reports the error, then tries to say sorry. If TTS itself is down, all we can do is log.
  private async turnFailed(
    turnNumber: number,
    stage: string,
    err: unknown,
    lang: Lang,
  ): Promise<void> {
    const message = errorText(err);
    this.log(`turn ${turnNumber}: ${stage} error: ${message}`);
    this.deps.send({ type: "error", stage: stage, message: message });
    if (stage === "tts") {
      return;
    }
    try {
      await this.speak(turnNumber, SORRY[lang], lang);
    } catch (sorryErr) {
      this.log(
        `turn ${turnNumber}: could not say sorry: ${errorText(sorryErr)}`,
      );
    }
  }

  // Waits for queued frames, saves a half-finished utterance, then the whole call.
  private async finish(): Promise<void> {
    await this.queue;
    // Stopped mid-sentence: save what we have, and reset the detector so a later
    // finish() (stop, then close) or more audio doesn't think the old sentence goes on.
    if (this.utterance.isCollecting) {
      this.endUtterance();
    }
    this.detector.reset();
    if (this.frames.length === 0) {
      return;
    }
    // Take the frames first, so a "stop" followed by close can't save them twice.
    const frames = this.frames;
    this.frames = [];
    const samples = new Int16Array(frames.length * frames[0].length);
    for (let i = 0; i < frames.length; i++) {
      samples.set(frames[i], i * frames[i].length);
    }
    await this.writeWav(`out-${this.callId}.wav`, samples);
  }

  private async writeWav(name: string, samples: Int16Array): Promise<void> {
    const file = path.join(RECORDINGS_DIR, name);
    try {
      await fs.mkdir(RECORDINGS_DIR, { recursive: true });
      await fs.writeFile(file, encodeWav(samples, SAMPLE_RATE));
      this.log(
        `saved ${file} (${(samples.length / SAMPLE_RATE).toFixed(2)} s)`,
      );
    } catch (err) {
      this.log(`could not save ${file}: ${(err as Error).message}`);
    }
  }

  private log(text: string): void {
    console.log(`[call ${this.callId}] ${text}`);
  }
}
