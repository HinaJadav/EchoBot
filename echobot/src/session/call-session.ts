import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { InferenceSession } from "onnxruntime-node";
import {
  bufferToInt16,
  concatPcm,
  FRAME_BYTES,
  SAMPLE_RATE,
} from "../audio/pcm.js";
import { encodeWav } from "../audio/wav.js";
import { parseMessage } from "../protocol/messages.js";
import { askLlm } from "../llm/ask.js";
import { SentenceSplitter } from "../llm/sentences.js";
import { SYSTEM_PROMPT } from "../llm/prompt.js";
import { errorText } from "../providers/http.js";
import type {
  ChatMessage,
  Lang,
  LanguageModel,
  SpeechToText,
  StreamingSpeechToText,
  StreamingTextToSpeech,
  SttStream,
  TextToSpeech,
  Transcript,
} from "../providers/providers.js";
import {
  latencySummary,
  TurnTimer,
  type TurnLatency,
} from "../latency/latency.js";
import { rms } from "../vad/energy.js";
import { Rechunker } from "../vad/rechunker.js";
import { SileroVad, VAD_CHUNK, VAD_CHUNK_MS } from "../vad/silero.js";
import { TurnDetector, type TurnOptions } from "../vad/turn-detector.js";
import { UtteranceCollector } from "../vad/utterance.js";
import {
  BargeInGuard,
  heardText,
  PlaybackClock,
  type SpokenPart,
} from "./barge-in.js";
import { ConversationState } from "./state.js";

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
  stt: SpeechToText; // REST, shared adapter (no per-call data); also the fallback
  sttStream: StreamingSpeechToText | null; // null = REST only (STT_STREAM=0)
  llm: LanguageModel;
  tts: TextToSpeech; // REST: always there, also the fallback
  ttsStream: StreamingTextToSpeech | null; // null = REST only (TTS_STREAM=0)
  sendAudio: (pcm: Int16Array) => void; // binary message: bot speech, PCM16 16 kHz
  // Public demo guard (step 19). Left out = no limit, recordings saved (local use).
  maxTurns?: number; // utterances per call; 0 = no limit
  saveRecordings?: boolean;
  endCall?: (reason: "turns") => void; // the server tells the page and closes the socket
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
  // Proof that the queue loses nothing: at the end of a call, both counts must match.
  private framesIn = 0;
  private framesDone = 0;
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
  // Streaming STT of the utterance being spoken now; null between utterances.
  private liveStt: SttStream | null = null;
  // listening / thinking / speaking. Each change is logged and sent to the browser.
  private readonly state: ConversationState;
  // When the browser will finish playing what we sent: "speaking" lasts until then.
  private readonly playback = new PlaybackClock();
  // The running turn's stop button. null between turns.
  private turnAbort: AbortController | null = null;
  private interruptedAtMs = 0; // playback time of the last barge-in
  // Coughs over the bot don't stop it; ~0.5 s of speech does (step 15).
  private readonly bargeInGuard: BargeInGuard;
  // This utterance was (partly) said while the bot spoke: its words may barge in.
  private overlapped = false;
  private closed = false; // socket gone: no more provider calls for this call
  // Step 16: the running turn's stopwatch (null between turns), and every finished
  // turn's step times, for the median / p95 table when the call ends.
  private turnTimer: TurnTimer | null = null;
  private readonly latencies: TurnLatency[] = [];

  constructor(callId: number, deps: SessionDeps) {
    this.callId = callId;
    this.deps = deps;
    this.vad = new SileroVad(deps.vadModel);
    this.detector = new TurnDetector(deps.turnOptions);
    const preRollMs = deps.turnOptions.minSpeechMs + PRE_ROLL_MS;
    this.utterance = new UtteranceCollector(
      Math.ceil(preRollMs / VAD_CHUNK_MS),
    );
    this.bargeInGuard = new BargeInGuard(deps.turnOptions.startThreshold);
    this.state = new ConversationState((from, to) => {
      this.log(`state ${from} → ${to}`);
      this.deps.send({ type: "state", state: to });
    });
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
    this.framesIn += 1;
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
    // Nobody is listening: stop the running turn, so a hang-up stops LLM + TTS spend.
    this.closed = true;
    if (this.turnAbort !== null) {
      this.turnAbort.abort();
    }
    void this.finish();
    void this.reportLatency();
  }

  // After the last turn ends (it may still be running when the socket closes).
  private async reportLatency(): Promise<void> {
    await this.settled();
    for (const line of latencySummary(this.latencies)) {
      this.log(line);
    }
  }

  // Frames received vs frames through VAD. Equal once settled() resolves.
  get frameCounts(): { in: number; done: number } {
    return { in: this.framesIn, done: this.framesDone };
  }

  private async processFrame(frame: Int16Array): Promise<void> {
    // Counted first: a frame that fails VAD is still "done" (logged, skipped), not lost.
    this.framesDone += 1;
    for (const chunk of this.rechunker.push(frame)) {
      const prob = await this.vad.probability(chunk);
      if (this.deps.vadDebug) {
        this.log(`prob ${prob.toFixed(2)}  rms ${Math.round(rms(chunk))}`);
      }
      this.utterance.add(chunk);
      // Inside an utterance: this chunk goes to STT now, not after the caller stops.
      if (this.liveStt !== null) {
        this.liveStt.send(chunk);
      }
      const event = this.detector.update(prob, VAD_CHUNK_MS);
      if (event === "speech_start") {
        this.overlapped = false;
        this.utterance.start();
        this.openSttStream();
        this.log("speech_start");
        this.deps.send({ type: "speech_start" });
      } else if (event === "speech_end") {
        this.endUtterance();
      }
      // Checked on every chunk, not only at speech_start: the caller may already be
      // mid-sentence when the bot starts (a reply to their previous sentence).
      if (this.detector.isSpeaking && this.state.current === "speaking") {
        this.overlapped = true;
        if (this.bargeInGuard.update(prob, VAD_CHUNK_MS)) {
          this.bargeIn();
        }
      } else {
        this.bargeInGuard.reset();
      }
    }
  }

  // The caller talks while the bot speaks: stop all three, at once.
  //   1. LLM + TTS: abort() → fetch / TTS socket close, queued sentences are skipped
  //   2. playback: "clear" → the browser drops the audio it has queued
  // History is fixed when the turn ends (keepOnlyHeard), when nothing can still write to it.
  private bargeIn(): void {
    if (this.state.current !== "speaking" || this.turnAbort === null) {
      return; // bot silent: an ordinary turn
    }
    const now = performance.now();
    this.interruptedAtMs = now;
    this.turnAbort.abort();
    this.playback.clear(now);
    this.deps.send({ type: "clear" });
    this.log(
      "barge-in: caller spoke over the bot, stopped LLM + TTS + playback",
    );
    this.state.moveTo("listening");
  }

  private endUtterance(): void {
    // The caller went quiet endSilenceMs ago, rounded up to whole VAD chunks
    // (600 → 19 chunks × 32 = 608 ms): that wait is part of what they feel.
    const chunks = Math.ceil(this.deps.turnOptions.endSilenceMs / VAD_CHUNK_MS);
    const timer = new TurnTimer(performance.now(), chunks * VAD_CHUNK_MS);
    this.deps.send({ type: "speech_end" });
    const samples = this.utterance.end();
    this.utteranceCount += 1;
    const maxTurns = this.deps.maxTurns ?? 0;
    if (maxTurns > 0 && this.utteranceCount > maxTurns) {
      // Over the limit: this utterance is never sent to STT (that would cost money).
      this.log(`turn limit ${maxTurns} reached, ending the call`);
      if (this.liveStt !== null) {
        this.liveStt.finish().catch(() => {}); // close the open STT stream
        this.liveStt = null;
      }
      this.deps.endCall?.("turns");
      return;
    }
    this.log(`speech_end (${(samples.length / SAMPLE_RATE).toFixed(2)} s)`);
    void this.writeWav(
      `utt-${this.callId}-${this.utteranceCount}.wav`,
      samples,
    );
    const turnNumber = this.utteranceCount;
    // finish() now, not when the turn starts: Sarvam can finalize while an earlier
    // turn is still running. .catch turns a failure into a value, because a rejected
    // promise that nobody awaits yet crashes Node ("unhandled rejection").
    let streamed: Promise<Transcript | Error> | null = null;
    if (this.liveStt !== null) {
      streamed = this.liveStt.finish().catch((err: unknown) => err as Error);
      this.liveStt = null;
    }
    // Said over the bot: "Stop." is ~0.2 s voiced, too short for the 500 ms VAD rule
    // (real call: utt-1-6.wav, 192 ms). Get its words now, not after the bot finishes;
    // the turn reuses them (an error here → the turn tries REST once more).
    if (this.overlapped) {
      const early = this.transcribe(turnNumber, samples, streamed).catch(
        (err: unknown) => err as Error,
      );
      streamed = early;
      void this.bargeInOnWords(turnNumber, early);
    }
    this.overlapped = false;
    this.turns = this.turns.then(() =>
      this.runTurnWithState(turnNumber, samples, streamed, timer),
    );
  }

  // Real words over the bot stop it; a cough or noise (STT: empty text) doesn't.
  private async bargeInOnWords(
    turnNumber: number,
    transcript: Promise<Transcript | Error>,
  ): Promise<void> {
    const heard = await transcript;
    if (heard instanceof Error || heard.text === "") {
      return;
    }
    if (this.state.current !== "speaking") {
      return; // VAD rule already stopped it, or the reply ended on its own
    }
    this.log(`turn ${turnNumber}: words over the bot "${heard.text}"`);
    this.bargeIn();
  }

  // speech_start: open a stream and send what we already have (pre-roll included).
  private openSttStream(): void {
    if (this.deps.sttStream === null) {
      return;
    }
    try {
      this.liveStt = this.deps.sttStream.open();
    } catch (err) {
      this.log(`stt stream not opened (${errorText(err)}), REST will be used`);
      return;
    }
    for (const chunk of this.utterance.collected()) {
      this.liveStt.send(chunk);
    }
  }

  // The stream's transcript if it worked, else REST on the saved utterance audio.
  private async transcribe(
    turnNumber: number,
    samples: Int16Array,
    streamed: Promise<Transcript | Error> | null,
  ): Promise<Transcript> {
    const startedAt = performance.now();
    const ms = () => Math.round(performance.now() - startedAt);
    if (streamed !== null) {
      const result = await streamed;
      if (!(result instanceof Error)) {
        this.log(`turn ${turnNumber}: stt (stream) +${ms()} ms`);
        return result;
      }
      this.log(
        `turn ${turnNumber}: stt stream failed (${errorText(result)}), using REST`,
      );
    }
    const heard = await this.deps.stt.transcribe(samples);
    this.log(`turn ${turnNumber}: stt (REST) +${ms()} ms`);
    return heard;
  }

  // thinking while the turn runs, back to listening when it ends, however it ends.
  private async runTurnWithState(
    turnNumber: number,
    samples: Int16Array,
    streamed: Promise<Transcript | Error> | null,
    timer: TurnTimer,
  ): Promise<void> {
    if (this.closed) {
      this.log(`turn ${turnNumber}: call closed, skipped`);
      return;
    }
    this.state.moveTo("thinking");
    this.turnTimer = timer;
    timer.mark("turnStart", performance.now());
    const abort = new AbortController();
    this.turnAbort = abort;
    const historyStart = this.history.length;
    const parts: SpokenPart[] = []; // what was spoken, and when it plays
    try {
      await this.runTurn(turnNumber, samples, streamed, abort.signal, parts);
      // Audio is sent faster than it plays: stay "speaking" (barge-in possible)
      // until the browser has played it all.
      await this.waitForPlayback(abort.signal);
    } finally {
      this.turnAbort = null;
      this.turnTimer = null;
      this.state.moveTo("listening");
    }
    this.recordLatency(turnNumber, timer);
    if (abort.signal.aborted) {
      this.keepOnlyHeard(turnNumber, historyStart, parts);
    }
  }

  // One line per turn now; the median / p95 table when the call ends.
  private recordLatency(turnNumber: number, timer: TurnTimer): void {
    const t = timer.result();
    if (t === null) {
      this.log(
        `turn ${turnNumber}: latency not counted (no audio reached the caller)`,
      );
      return;
    }
    this.latencies.push(t);
    // The page draws this as a bar per turn (step 18): the pipeline, visible in a demo.
    this.deps.send({ type: "latency", turn: turnNumber, ...t });
    this.log(
      `turn ${turnNumber}: latency endSilence ${t.endSilence} + wait ${t.wait} + stt ${t.stt} + llm ${t.llm} + tts ${t.tts} = voice-to-voice ${t.voiceToVoice} ms`,
    );
  }

  private async waitForPlayback(signal: AbortSignal): Promise<void> {
    const left = this.playback.endsAtMs - performance.now();
    if (left <= 0) {
      return;
    }
    // Rejects with AbortError on barge-in: then we stop waiting at once.
    await sleep(left, undefined, { signal: signal }).catch(() => {});
  }

  // After a barge-in the history must hold what the caller HEARD, not the full reply:
  // else the LLM thinks it said "...and bring your reports" when it was cut off.
  private keepOnlyHeard(
    turnNumber: number,
    historyStart: number,
    parts: SpokenPart[],
  ): void {
    if (this.history.length === historyStart) {
      return; // no user message this turn (STT failed, a sorry line was cut)
    }
    // Keep the caller's words; drop the reply and any tool rounds of this turn.
    this.history.length = historyStart + 1;
    const heard = heardText(parts, this.interruptedAtMs);
    if (heard === "") {
      // Nothing heard: no reply in history. An unanswered user message would
      // break the next request, so this turn is undone like an LLM error.
      this.history.length = historyStart;
    } else {
      this.history.push({ role: "assistant", content: heard });
    }
    this.log(`turn ${turnNumber}: interrupted, caller heard "${heard}"`);
    this.deps.send({ type: "interrupted", heard: heard });
  }

  // One turn. Never throws: a provider error is logged and reported, and the call goes on.
  private async runTurn(
    turnNumber: number,
    samples: Int16Array,
    streamed: Promise<Transcript | Error> | null,
    signal: AbortSignal,
    parts: SpokenPart[],
  ): Promise<void> {
    let heard;
    try {
      heard = await this.transcribe(turnNumber, samples, streamed);
      this.turnTimer?.mark("transcript", performance.now());
    } catch (err) {
      await this.turnFailed(turnNumber, "stt", err, DEFAULT_LANG, signal);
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

    // Each finished sentence goes to TTS at once, while the LLM keeps writing.
    // A promise chain keeps them in order: sentence 2 is never heard before 1.
    const startedAt = performance.now();
    const ms = () => Math.round(performance.now() - startedAt);
    const splitter = new SentenceSplitter();
    let speech: Promise<void> = Promise.resolve();
    let sentenceCount = 0;
    let ttsBroken = false;
    const say = (sentence: string) => {
      sentenceCount += 1;
      const n = sentenceCount;
      this.log(`turn ${turnNumber}: sentence ${n} ready +${ms()} ms`);
      this.turnTimer?.mark("firstSentence", performance.now());
      speech = speech.then(async () => {
        if (ttsBroken || signal.aborted) {
          return; // TTS already failed this turn (one error is enough), or barge-in
        }
        try {
          await this.speak(
            turnNumber,
            String(n),
            sentence,
            lang,
            signal,
            parts,
          );
          this.log(`turn ${turnNumber}: sentence ${n} sent +${ms()} ms`);
        } catch (err) {
          if (signal.aborted) {
            return; // stopped on purpose, not a TTS error
          }
          // The reply is on screen; we just can't say it. Log and go on.
          ttsBroken = true;
          await this.turnFailed(turnNumber, "tts", err, lang, signal);
        }
      });
    };

    let replyText;
    try {
      replyText = await askLlm(
        this.deps.llm,
        this.history,
        (piece) => {
          for (const sentence of splitter.push(piece)) {
            say(sentence);
          }
        },
        signal,
      );
    } catch (err) {
      if (signal.aborted) {
        await speech; // let the stopped sentence settle; history is fixed after the turn
        return;
      }
      // Undo this turn (user message + any half-done tool rounds): an unanswered
      // user message or tool call breaks the next request.
      this.history.length = historyBefore;
      await speech; // sentences already queued finish first, then the sorry
      await this.turnFailed(turnNumber, "llm", err, lang, signal);
      return;
    }
    this.log(`turn ${turnNumber}: llm done +${ms()} ms "${replyText}"`);
    this.deps.send({ type: "reply", text: replyText });
    // The last sentence has no space after it, so only flush() gives it to us.
    // Empty reply → null → nothing to say (TTS rejects empty text).
    const rest = splitter.flush();
    if (rest !== null) {
      say(rest);
    }
    await speech;
  }

  // TTS → browser, chunk by chunk when streaming. Saves reply-<call>-<turn>-<part>.wav:
  // listen to exactly what was sent.
  // parts: gets this sentence with its play times, so a barge-in knows what was heard.
  private async speak(
    turnNumber: number,
    part: string,
    text: string,
    lang: Lang,
    signal: AbortSignal,
    parts: SpokenPart[],
  ) {
    const startedAt = performance.now();
    const sent: Int16Array[] = [];
    const play = (pcm: Int16Array) => {
      if (signal.aborted) {
        return; // after "clear": not one more chunk may reach the caller
      }
      const at = this.playback.add(pcm.length, performance.now());
      if (sent.length === 0) {
        const ms = Math.round(performance.now() - startedAt);
        this.log(`turn ${turnNumber}: part ${part} first audio after ${ms} ms`);
        parts.push({ text: text, startMs: at.startMs, endMs: at.endMs });
      } else {
        parts[parts.length - 1].endMs = at.endMs;
      }
      this.turnTimer?.mark("firstAudio", performance.now());
      this.state.moveTo("speaking");
      this.deps.sendAudio(pcm);
      sent.push(pcm);
    };
    if (this.deps.ttsStream === null) {
      play(await this.deps.tts.synthesize(text, lang, signal));
    } else {
      try {
        await this.deps.ttsStream.stream(text, lang, play, signal);
      } catch (err) {
        // Half a sentence already played: saying it again from the start sounds worse
        // than stopping. Nothing played yet: REST can still say all of it.
        // Barge-in: say nothing more at all.
        if (sent.length > 0 || signal.aborted) {
          throw err;
        }
        this.log(
          `turn ${turnNumber}: tts stream failed (${errorText(err)}), using REST`,
        );
        play(await this.deps.tts.synthesize(text, lang, signal));
      }
    }
    const pcm = concatPcm(sent);
    this.log(
      `turn ${turnNumber}: spoke ${(pcm.length / SAMPLE_RATE).toFixed(2)} s in ${sent.length} chunks "${text}"`,
    );
    void this.writeWav(`reply-${this.callId}-${turnNumber}-${part}.wav`, pcm);
  }

  // Reports the error, then tries to say sorry. If TTS itself is down, all we can do is log.
  private async turnFailed(
    turnNumber: number,
    stage: string,
    err: unknown,
    lang: Lang,
    signal: AbortSignal,
  ): Promise<void> {
    const message = errorText(err);
    this.log(`turn ${turnNumber}: ${stage} error: ${message}`);
    this.deps.send({ type: "error", stage: stage, message: message });
    if (stage === "tts") {
      return;
    }
    try {
      // Own parts list: a cut-off sorry line is not part of the history.
      await this.speak(turnNumber, "sorry", SORRY[lang], lang, signal, []);
    } catch (sorryErr) {
      if (signal.aborted) {
        return; // the caller talked over the sorry line: fine
      }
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
    this.log(`frames: ${this.framesIn} in, ${this.framesDone} through VAD`);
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
    if (this.deps.saveRecordings === false) {
      return; // public demo: visitors' voices are not stored
    }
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
