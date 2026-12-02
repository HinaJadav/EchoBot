// chat.ts: console chat with tool calling. npx tsx --env-file=.env ex4/chat.ts
import * as readline from "readline/promises";
import { OpenAiCompatibleLlm, ChatMessage } from "./providers";
import { runTurn } from "./turn";
import { SYSTEM_PROMPT } from "./prompt";

(async () => {
  const llm = new OpenAiCompatibleLlm();
  const history: ChatMessage[] = [{ role: "system", content: SYSTEM_PROMPT }];
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  while (true) {
    let user = "";
    try { user = await rl.question("\nyou: "); } catch { break; } // input closed (Ctrl+D)
    if (!user.trim()) break;                                       // empty line = quit
    history.push({ role: "user", content: user });

    const t0 = performance.now();
    let first = 0;
    await runTurn(history, llm, (sentence) => {
      if (!first) first = performance.now() - t0;
      console.log(`bot (sentence → TTS): ${sentence}`);
    });
    const used = history.filter((m) => m.role === "tool").length;
    console.log(`[first sentence after ${first.toFixed(0)} ms, total ${(performance.now() - t0).toFixed(0)} ms, tool results in history: ${used}]`);
  }
  rl.close();
})();
