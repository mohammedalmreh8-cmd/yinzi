---
title: Yinzi
emoji: "🎧"
colorFrom: indigo
colorTo: pink
sdk: docker
app_port: 7860
pinned: false
---

# Yinzi · Hear English in Chinese

Type or paste any English word or sentence and hear it spoken in natural Chinese by a native neural voice. Tap any character to replay its exact sound **as it is pronounced in the full sentence**.

## What it does

1. You type English (e.g. "The weather is beautiful today.")
2. Yinzi translates it to natural Simplified Chinese (今天天气好极了。)
3. A native Microsoft Edge neural voice speaks the Chinese
4. Every character is clickable, replaying its exact audio segment from the sentence

Because the audio is synthesized once for the whole sentence and then sliced by the engine's word-boundary timing, each character keeps the pronunciation it has **in context** — not an isolated dictionary reading. Pinyin is also computed per word segment, so polyphonic characters (多音字) get the correct tone.

## Features

- English to Chinese translation (MyMemory API)
- 8 native Mandarin neural voices, including two regional dialects
- Context-aware pinyin with tone marks and tone numbers
- Tap any character to hear its exact in-sentence pronunciation
- Full-sentence playback with live waveform and progress
- Adjustable speed and pitch
- Light and dark themes, fully responsive
- Server-side caching of translations and audio

## Tech stack

- **Backend**: Node.js + Express
- **Translation**: MyMemory API
- **TTS engine**: [`edge-tts`](https://github.com/rany2/edge-tts) (Python) driving Microsoft Edge's native neural voices
- **Pinyin**: [`pinyin-pro`](https://github.com/zh-lx/pinyin-pro)
- **Frontend**: Vanilla JS + Web Audio API (precise segment playback)

## Requirements

- Node.js >= 18
- Python 3.9+

## Setup

```bash
# Install Node dependencies
npm install

# Install the Python TTS engine
pip install --break-system-packages -r requirements.txt
```

## Run

```bash
npm start
```

Then open http://localhost:3000

## How it works

1. The frontend sends the English text and voice settings to `/api/analyze`.
2. The backend translates English to Simplified Chinese (or speaks Chinese directly if the input already contains Chinese).
3. A persistent Python worker running `edge-tts` returns the full Chinese MP3 plus word-boundary timings.
4. Boundaries are aligned back onto individual characters, and pinyin is generated per word segment for accurate polyphone handling.
5. The browser decodes the MP3 once with the Web Audio API; clicking a character plays only its time slice from the decoded buffer, guaranteeing identical pronunciation to the sentence.

## API

### `POST /api/analyze`

```json
{
  "text": "I want to learn Chinese.",
  "voice": "zh-CN-XiaoxiaoNeural",
  "rate": 0,
  "pitch": 0
}
```

Returns the English input, Chinese translation, base64 MP3, per-character tokens (pinyin, tone, start/end times), and word segments.

### `GET /api/voices`

Returns the list of available native voices.

## Deployment

This app is a **long-running Node server plus a persistent Python worker**, so it
needs a host that supports both (not a static/serverless platform like Vercel).

The included `Dockerfile` installs Node + `edge-tts` and starts the server on
port `7860`, so any container host works.

### Hugging Face Spaces (recommended, free, no card)

1. Create a Space at <https://huggingface.co/new-space>:
   **SDK = Docker**, **Hardware = CPU basic (free)**.
2. Add the Space as a git remote and push this repo to it:

   ```bash
   git remote add space https://huggingface.co/spaces/<USER>/<SPACE>
   git push space main
   ```

   The Space builds the `Dockerfile` (~3 min), goes **Running**, and gives you a
   public URL. The health check is `/api/health`.

### Render

A `render.yaml` blueprint is provided. **New → Blueprint → pick the repo**; it
reads the file, builds the `Dockerfile`, and deploys. Pick the **Free** instance
type — the free web service does not need a card (Render may try to upsell a paid
type that does; this app fits the free tier).

### Any Docker host (Railway, Fly.io, VPS)

```bash
docker build -t yinzi .
docker run -p 7860:7860 yinzi
```

## License

MIT
