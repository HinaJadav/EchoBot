# EchoBot

My step-by-step rebuild of the voice echo bot. Plan and current step: `../docs/progress.md`.

## Run

```
npm install
copy .env.example .env      # PowerShell; edit .env if needed
npm start                   # then open http://localhost:8080
```

## Scripts

| Command          | Does                                               |
| ---------------- | -------------------------------------------------- |
| `npm start`      | runs the server with `tsx` (no build step)         |
| `npm test`       | runs Vitest tests (`src/**/*.test.ts`)             |
| `npm run lint`   | ESLint                                             |
| `npm run format` | Prettier rewrites files                            |
| `npm run check`  | tsc + ESLint + Prettier check + tests (pre-commit) |

## Structure

```
echobot/
├─ public/            browser files, served as they are
│  └─ index.html
├─ src/
│  ├─ server.ts       entry point: HTTP + WebSocket wiring only
│  ├─ config.ts       the only file that reads .env / process.env
│  └─ protocol/       messages on the socket (one folder per topic)
│     ├─ messages.ts
│     └─ messages.test.ts   tests sit next to the code they test
├─ .env.example       placeholders, committed
├─ .env               real values, gitignored
└─ eslint.config.js, tsconfig.json, package.json
```

Later steps add `src/audio/`, `src/vad/`, `src/providers/`, `src/session/` the same way.
