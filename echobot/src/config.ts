import type { Lang } from "./providers/providers.js";

// All settings come from here. No other file reads process.env.
export type Config = {
  onVercel: boolean; // Vercel sets VERCEL=1: it opens the port, we only export the server
  port: number;
  endSilenceMs: number; // silence that ends a turn: lower = faster reply, more cut-off sentences
  vadDebug: boolean; // log every 32 ms chunk's speech probability and loudness
  sarvamBaseUrl: string; // STT + TTS. http://localhost:9999 = mock server
  sarvamApiKey: string;
  llmBaseUrl: string; // any OpenAI-compatible API, e.g. https://api.sarvam.ai/v1
  llmApiKey: string;
  llmModel: string;
  ttsSpeaker: string; // must be a voice of the TTS model (bulbul:v3: shubh, ritu, ...)
  // Speaking speed per language, 0.5-2.0 (Sarvam's pace). 1.0 is not the same speed
  // in every language, so each one gets its own knob.
  ttsPace: Record<Lang, number>;
  ttsStream: boolean; // true = TTS over WebSocket (audio in chunks), REST as fallback
  sttStream: boolean; // true = STT over WebSocket while the caller speaks, REST as fallback
  // Public demo guard (step 19). Off locally; render.yaml turns it on.
  demoCode: string | null; // null = no code needed
  maxCallSeconds: number; // 0 = no limit
  maxTurns: number; // 0 = no limit
  saveRecordings: boolean; // false on a public demo: don't store visitors' voices
};

type Env = Record<string, string | undefined>;

// Reads a whole number in min..max, or the default when unset. Throws on anything else.
function readInt(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const text = env[name] ?? String(fallback);
  const value = Number(text);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `${name} must be a whole number ${min}-${max}, got "${text}"`,
    );
  }
  return value;
}

// Reads a decimal number in min..max, or the default when unset. Throws on anything else.
function readDecimal(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const text = env[name] ?? String(fallback);
  const value = Number(text);
  // Number("") is 0, so a blank value is caught by the range check.
  if (Number.isNaN(value) || value < min || value > max) {
    throw new Error(`${name} must be a number ${min}-${max}, got "${text}"`);
  }
  return value;
}

// Reads a text setting that has no safe default (keys, URLs). Throws if missing or empty.
function readText(env: Env, name: string): string {
  const text = env[name];
  if (text === undefined || text.trim() === "") {
    throw new Error(`Missing ${name} in .env (see .env.example)`);
  }
  return text.trim();
}

// A text setting that may be left out. Unset or blank = null (feature off).
function readOptionalText(env: Env, name: string): string | null {
  const text = env[name];
  if (text === undefined || text.trim() === "") {
    return null;
  }
  return text.trim();
}

// Pure: takes the env as input, so tests can pass any values.
export function readConfig(env: Env): Config {
  const onVercel = env.VERCEL === "1";
  // A public deploy with no code would let anyone spend the Sarvam key, so the server
  // refuses to start instead. Always on for Vercel; render.yaml sets REQUIRE_DEMO_CODE=1.
  const codeRequired = onVercel || env.REQUIRE_DEMO_CODE === "1";
  if (codeRequired && readOptionalText(env, "DEMO_CODE") === null) {
    throw new Error(
      "REQUIRE_DEMO_CODE=1 or Vercel, but DEMO_CODE is empty: set DEMO_CODE in the host's environment variables",
    );
  }
  return {
    onVercel: onVercel,
    port: readInt(env, "PORT", 8080, 1, 65535),
    endSilenceMs: readInt(env, "END_SILENCE_MS", 600, 100, 5000),
    vadDebug: env.VAD_DEBUG === "1",
    // Trailing "/" removed, so we can always add "/speech-to-text" etc.
    sarvamBaseUrl: readText(env, "SARVAM_BASE_URL").replace(/\/$/, ""),
    sarvamApiKey: readText(env, "SARVAM_API_KEY"),
    llmBaseUrl: readText(env, "LLM_BASE_URL").replace(/\/$/, ""),
    llmApiKey: readText(env, "LLM_API_KEY"),
    llmModel: readText(env, "LLM_MODEL"),
    ttsSpeaker: env.TTS_SPEAKER ?? "shubh",
    ttsPace: {
      "en-IN": readDecimal(env, "TTS_PACE_EN", 1, 0.5, 2),
      "hi-IN": readDecimal(env, "TTS_PACE_HI", 1, 0.5, 2),
      "gu-IN": readDecimal(env, "TTS_PACE_GU", 1, 0.5, 2),
    },
    // On unless set to 0: "0" lets you compare against plain REST (step 9).
    ttsStream: env.TTS_STREAM !== "0",
    sttStream: env.STT_STREAM !== "0",
    demoCode: readOptionalText(env, "DEMO_CODE"),
    maxCallSeconds: readInt(env, "MAX_CALL_SECONDS", 0, 0, 3600),
    maxTurns: readInt(env, "MAX_TURNS", 0, 0, 1000),
    saveRecordings: env.SAVE_RECORDINGS !== "0",
  };
}

// Loads .env (Node built-in, no dotenv package), then reads it once at startup.
export function loadConfig(): Config {
  try {
    process.loadEnvFile(".env");
  } catch (err) {
    // No .env file is fine: defaults are used. Any other error (bad file) must stop us.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
  return readConfig(process.env);
}
