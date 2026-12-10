// All settings come from here. No other file reads process.env.
export type Config = {
  port: number;
  endSilenceMs: number; // silence that ends a turn: lower = faster reply, more cut-off sentences
  vadDebug: boolean; // log every 32 ms chunk's speech probability and loudness
  sarvamBaseUrl: string; // STT + TTS. http://localhost:9999 = mock server
  sarvamApiKey: string;
  llmBaseUrl: string; // any OpenAI-compatible API, e.g. https://api.sarvam.ai/v1
  llmApiKey: string;
  llmModel: string;
  ttsSpeaker: string; // must be a voice of the TTS model (bulbul:v3: shubh, ritu, ...)
  ttsStream: boolean; // true = TTS over WebSocket (audio in chunks), REST as fallback
  sttStream: boolean; // true = STT over WebSocket while the caller speaks, REST as fallback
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

// Reads a text setting that has no safe default (keys, URLs). Throws if missing or empty.
function readText(env: Env, name: string): string {
  const text = env[name];
  if (text === undefined || text.trim() === "") {
    throw new Error(`Missing ${name} in .env (see .env.example)`);
  }
  return text.trim();
}

// Pure: takes the env as input, so tests can pass any values.
export function readConfig(env: Env): Config {
  return {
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
    // On unless set to 0: "0" lets you compare against plain REST (step 9).
    ttsStream: env.TTS_STREAM !== "0",
    sttStream: env.STT_STREAM !== "0",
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
