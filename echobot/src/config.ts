// All settings come from here. No other file reads process.env.
export type Config = {
  port: number;
  endSilenceMs: number; // silence that ends a turn: lower = faster reply, more cut-off sentences
  vadDebug: boolean; // log every 32 ms chunk's speech probability and loudness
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

// Pure: takes the env as input, so tests can pass any values.
export function readConfig(env: Env): Config {
  return {
    port: readInt(env, "PORT", 8080, 1, 65535),
    endSilenceMs: readInt(env, "END_SILENCE_MS", 600, 100, 5000),
    vadDebug: env.VAD_DEBUG === "1",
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
