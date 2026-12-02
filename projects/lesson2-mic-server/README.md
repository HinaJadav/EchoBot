# Lesson 2: Browser mic → WebSocket → WAV

## Folder

```
lesson2-mic-server/
  package.json
  tsconfig.json
  audio.ts              helpers from Lesson 1 (WAV writer, μ-law, resampling…)
  server.ts             serves the page + receives audio over WebSocket, saves out-N.wav
  public/
    index.html          Start / Stop buttons, mic capture
    mic-processor.js    AudioWorklet: 48 kHz float → 16 kHz PCM16, 20 ms chunks
```

## Run

```bash
npm install
npm start
```

Then open **http://localhost:8080** in Chrome (must be `localhost`, not your IP address, or the mic won't work).

1. Click **Start talking** and allow the microphone.
2. Talk for about 10 seconds.
3. Click **Stop**.
4. The terminal shows `saved out-1.wav: X s of audio in Y s of real time`. X and Y should be about equal.
5. Open `out-1.wav` in the project folder and listen. It should sound like you, at normal speed.

## If something's wrong

| Symptom | Likely cause |
|---|---|
| Chipmunk or slow-motion audio | Sample rate mismatch |
| Loud static | Byte order or format mix-up |
| Silence / 0 chunks | Mic permission denied, or page not opened on localhost |
| `EADDRINUSE` | Port 8080 is busy: stop the other server or change `PORT` in server.ts |
