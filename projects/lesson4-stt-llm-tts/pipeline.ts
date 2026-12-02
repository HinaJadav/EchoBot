// pipeline.ts: one full turn offline: utterance WAV → STT → LLM → TTS → reply WAV, with timings
// npx tsx --env-file=.env ex4/pipeline.ts utt-1-1.wav
import { writeWav } from "./audio";
import { SarvamStt, SarvamTts, OpenAiCompatibleLlm, readWav, concat, ChatMessage, Lang } from "./providers";
import { runTurn } from "./turn";
import { SYSTEM_PROMPT } from "./prompt";

const VOICE = "priya";
const toLang = (l: string | null): Lang => (l === "gu-IN" || l === "hi-IN" ? l : "en-IN");

(async () => {
  const file = process.argv[2];
  if (!file) throw new Error("usage: pipeline.ts <utterance.wav>");
  const { samples } = readWav(file);
  const stt = new SarvamStt(), tts = new SarvamTts(), llm = new OpenAiCompatibleLlm();
  const t = { start: performance.now(), stt: 0, firstSentence: 0, firstAudio: 0, end: 0 };

  // 1. STT
  const { text, lang } = await stt.transcribe(samples, "unknown");
  t.stt = performance.now();
  console.log(`caller (${lang}): ${text}`);

  // 2. LLM, with each finished sentence sent to TTS straight away (in order)
  const history: ChatMessage[] = [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: text }];
  const audioParts: Promise<Int16Array>[] = [];
  await runTurn(history, llm, (sentence) => {
    if (!t.firstSentence) t.firstSentence = performance.now();
    console.log(`bot: ${sentence}`);
    const p = tts.synthesize(sentence, toLang(lang), VOICE);
    if (audioParts.length === 0) p.then(() => (t.firstAudio = performance.now()));
    audioParts.push(p);
  });

  // 3. Collect the audio in sentence order and save it
  const reply = concat(await Promise.all(audioParts));
  t.end = performance.now();
  writeWav("reply.wav", reply, 16000);

  const ms = (a: number, b: number) => `${(a - b).toFixed(0)} ms`;
  console.log({
    stt: ms(t.stt, t.start),
    llmFirstSentence: ms(t.firstSentence, t.stt),
    ttsFirstAudio: ms(t.firstAudio, t.firstSentence),
    firstAudioTotal: ms(t.firstAudio, t.start),
    replySeconds: (reply.length / 16000).toFixed(2),
  });
})();
