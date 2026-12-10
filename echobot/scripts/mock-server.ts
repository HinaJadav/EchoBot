// Runs the fake providers on port 9999. Usage: npm run mock (in its own terminal).
import { createMockServer } from "../src/mock/mock-server.js";

const PORT = 9999;
const server = createMockServer((line) => console.log(`[mock] ${line}`));
// Without this handler a busy port crashes with a 20-line stack trace.
server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `port ${PORT} is busy: a mock is already running. Use it, or stop it first.`,
    );
    process.exit(1);
  }
  throw err;
});
server.listen(PORT, () => {
  console.log(`mock providers on http://localhost:${PORT}`);
});
