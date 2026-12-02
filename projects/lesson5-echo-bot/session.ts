// session.ts: one CallSession per connection. VAD → STT → LLM → TTS, with barge-in and latency logs
import WebSocket from "ws";
import * as ort from "onnxruntime-node";
import { Rechunker, SileroVad, TurnDetector } from "./vad";
import { SarvamStt, OpenAiCompatibleLlm, ChatMessage, Lang, concat } from "./providers";
import { SttStream, TtsStream } from "./streaming";
import { runTurn } from "./turn";
import { SYSTEM_PROMPT } from "./prompt";

type State = "listening" | "thinking" | "speaking";

const KEY = process.env.SARVAM_API_KEY ?? "";
const TTS_MODEL = process.env.TTS_MODEL ?? "bulbul:v3";
const TTS_VOICE = process.env.TTS_VOICE ?? "priya";
const END_SILENCE_MS = 600;
const PREROLL_FRAMES = 20;               // 400 ms

const now = () => performance.now();

type TurnTimes = { speechEnd: number; sttFinal: number; llmFirstToken: number; firstSentence: number; ttsFirstAudio: number };

export class CallSession {
  state: State = "listening";

  // input side
  private rechunk = new Rechunker(SileroVad.CHUNK);
  private vad: SileroVad;
  private turns = new TurnDetector({ startThreshold: 0.5, endThreshold: 0.35, minSpeechMs: 200, endSilenceMs: END_SILENCE_MS });
  private preroll: Int16Array[] = [];
  private utterance: Int16Array[] = [];  // kept for the REST fallback
  private stt: SttStream | null = null;
  private queue = Promise.resolve();

  // output side
  private history: ChatMessage[] = [{ role: "system", content: SYSTEM_PROMPT }];
  private abort: AbortController | null = null;
  private tts: TtsStream | null = null;
  private spoken: string[] = [];         // sentences sent to TTS in the current reply

  // measurements
  private times: TurnTimes | null = null;
  private totals: number[] = [];

  private llm = new OpenAiCompatibleLlm();
  private restStt = new SarvamStt();

  constructor(private ws: WebSocket, model: ort.InferenceSession, private id: number) {
    this.vad = new SileroVad(model);
  }

  // ---------------- messages from the browser ----------------
  onAudio(buf: Buffer) {
    const copy = new Uint8Array(buf);
    const frame = new Int16Array(copy.buffer, 0, copy.length >> 1);
    this.queue = this.queue.then(() => this.processFrame(frame)).catch((e) => this.log(`frame error: ${e.message}`));
  }

  onEvent(msg: any) {
    if (msg.type === "playback_done" && this.state === "speaking" && !this.abort) {
      this.state = "listening";          // the caller has heard the whole reply
    }
  }

  // ---------------- input: VAD and STT ----------------
  private async processFrame(frame: Int16Array) {
    this.preroll.push(frame);
    if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
    if (this.turns.isSpeaking) { this.utterance.push(frame); this.stt?.write(frame); }

    for (const chunk of this.rechunk.push(frame)) {
      const event = this.turns.update(await this.vad.probability(chunk), 32);
      if (event === "speech_start") this.onSpeechStart();
      if (event === "speech_end") this.onSpeechEnd();   // not awaited: keep listening while we think
    }
  }

  private onSpeechStart() {
    this.log(`speech_start (state: ${this.state})`);
    if (this.state === "speaking" || this.state === "thinking") this.bargeIn();
    this.utterance = [...this.preroll];
    this.stt = new SttStream(KEY, "unknown");          // open now, so it's ready when they stop
    for (const f of this.preroll) this.stt.write(f);
  }

  private async onSpeechEnd() {
    const t: TurnTimes = { speechEnd: now(), sttFinal: 0, llmFirstToken: 0, firstSentence: 0, ttsFirstAudio: 0 };
    this.times = t;
    const audio = concat(this.utterance);
    const stt = this.stt;
    this.stt = null;
    this.log(`speech_end (${(audio.length / 16000).toFixed(2)} s)`);

    // 1. Final transcript: streaming first, REST as a fallback
    let text = "", lang: string | null = null;
    try {
      ({ text, lang } = await stt!.finish());
    } catch (e: any) {
      this.log(`streaming STT failed (${e.message}); using REST`);
      try { ({ text, lang } = await this.restStt.transcribe(audio, "unknown")); }
      catch (e2: any) { this.log(`REST STT failed too: ${e2.message}`); return; }
    }
    t.sttFinal = now();
    if (this.times !== t) return;                       // a newer turn started meanwhile
    if (!text.trim()) { this.log("empty transcript, ignoring"); return; }
    this.sendJson({ type: "transcript", text, lang });
    this.log(`caller (${lang}): ${text}`);

    await this.reply(text, toLang(lang), t);
  }

  // ---------------- output: LLM and TTS ----------------
  private async reply(text: string, lang: Lang, t: TurnTimes) {
    this.state = "thinking";
    this.history.push({ role: "user", content: text });
    const abort = new AbortController();
    this.abort = abort;
    this.spoken = [];

    let audioSamples = 0;                              // how much audio this reply sent

    // open TTS now, in parallel with the LLM, so the connection is ready for sentence 1
    const tts = new TtsStream(KEY, TTS_MODEL, lang, TTS_VOICE,
      (pcm) => {
        if (abort.signal.aborted) return;
        if (!t.ttsFirstAudio) { t.ttsFirstAudio = now(); this.state = "speaking"; this.logLatency(t); }
        audioSamples += pcm.length;
        this.ws.send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)); // PCM16 to the browser
      },
      (e) => this.log(e.message));
    this.tts = tts;

    try {
      await runTurn(this.history, tracked(this.llm, () => { if (!t.llmFirstToken) t.llmFirstToken = now(); }),
        (sentence) => {
          if (abort.signal.aborted) return;
          if (!t.firstSentence) t.firstSentence = now();
          this.spoken.push(sentence);
          this.sendJson({ type: "reply", text: sentence });
          tts.speak(sentence);
        },
        abort.signal);
      await tts.finish();
    } catch (e: any) {
      if (!abort.signal.aborted) this.log(`reply failed: ${e.message}`);
    } finally {
      if (this.abort === abort) {
        this.abort = null;                             // the reply is fully generated (not necessarily played)
        // safety net: if the browser's "playback_done" got lost, go back to listening
        // once the audio must have finished playing
        const playEnd = (t.ttsFirstAudio || now()) + (audioSamples / 16000) * 1000 + 500;
        setTimeout(() => {
          if (this.state === "speaking" && !this.abort && this.times === t) this.state = "listening";
        }, Math.max(0, playEnd - now()));
      }
    }
  }

  // ---------------- barge-in ----------------
  private bargeIn() {
    this.log("BARGE-IN: stopping LLM, TTS and playback");
    this.abort?.abort();                               // 1. stop the LLM request
    this.abort = null;
    this.tts?.cancel();                                // 2. stop TTS generation
    this.tts = null;
    this.sendJson({ type: "clear" });                  // 3. drop audio buffered in the browser
    this.times = null;

    // the caller didn't hear the whole reply: say so in the history
    const last = this.history[this.history.length - 1];
    const heard = this.spoken.join(" ");
    if (last.role === "user") {
      this.history.push({ role: "assistant", content: heard ? `${heard} [interrupted by caller]` : "[interrupted before replying]" });
    } else if (last.role === "assistant" && last.content) {
      last.content += " [interrupted by caller]";
    }
    this.state = "listening";
  }

  // ---------------- helpers ----------------
  private logLatency(t: TurnTimes) {
    const r = {
      stt: Math.round(t.sttFinal - t.speechEnd),
      llm: Math.round(t.llmFirstToken - t.sttFinal),
      firstSentence: Math.round(t.firstSentence - t.llmFirstToken),
      tts: Math.round(t.ttsFirstAudio - t.firstSentence),
      total: Math.round(t.ttsFirstAudio - t.speechEnd),
      realTotal: Math.round(t.ttsFirstAudio - t.speechEnd + END_SILENCE_MS), // + the silence VAD waited for
    };
    this.totals.push(r.realTotal);
    this.log(`LATENCY ${JSON.stringify(r)}`);
    this.sendJson({ type: "latency", ...r });
  }

  end() {
    this.abort?.abort();
    this.tts?.cancel();
    this.stt?.close();
    if (this.totals.length) {
      const s = [...this.totals].sort((a, b) => a - b);
      const pick = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
      this.log(`call summary: ${s.length} turns, median ${pick(0.5)} ms, p95 ${pick(0.95)} ms (end of speech → first audio, incl. ${END_SILENCE_MS} ms silence)`);
    }
  }

  private sendJson(o: object) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o));
  }
  private log(msg: string) {
    console.log(`[call ${this.id}] ${new Date().toISOString().slice(11, 23)} ${msg}`);
  }
}

const toLang = (l: string | null): Lang => (l === "gu-IN" || l === "hi-IN" ? l : "en-IN");

// wrap the LLM so we can time its first token without changing runTurn
function tracked(llm: OpenAiCompatibleLlm, onFirstEvent: () => void) {
  return {
    async *stream(...args: Parameters<OpenAiCompatibleLlm["stream"]>) {
      for await (const ev of llm.stream(...args)) { onFirstEvent(); yield ev; }
    },
  };
}
