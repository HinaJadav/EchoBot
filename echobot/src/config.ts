// All settings come from here. No other file reads process.env.
export type Config = { port: number };

// Pure: takes the env as input, so tests can pass any values.
export function readConfig(env: Record<string, string | undefined>): Config {
  const portText = env.PORT ?? "8080";
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a whole number 1-65535, got "${portText}"`);
  }
  return { port };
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
