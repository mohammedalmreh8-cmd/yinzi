---
title: Yinzi
emoji: "🎧"
colorFrom: indigo
colorTo: pink
sdk: gradio
app_file: app.py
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

- English to Chinese translation (Microsoft Edge, MyMemory fallback)
- 12 native voices, including Mandarin voices and multilingual ones
- Context-aware pinyin with tone marks and tone numbers
- Tap any character to hear its exact in-sentence pronunciation
- Full-sentence playback with live waveform and progress
- Adjustable speed and pitch
- Light and dark themes, fully responsive
- Server-side caching of translations and audio

## Tech stack

- **Backend**: Python + FastAPI (Gradio app for the Space runtime)
- **Translation**: Microsoft Edge translator (MyMemory fallback)
- **TTS engine**: [`edge-tts`](https://github.com/rany2/edge-tts) driving Microsoft Edge's native neural voices
- **Pinyin**: [`pypinyin`](https://github.com/mozillazg/python-pinyin)
- **Frontend**: Vanilla JS + Web Audio API (precise segment playback)

## Requirements

- Python 3.10+

## Setup

```bash
pip install --break-system-packages -r requirements.txt
```

## Run

```bash
python app.py
```

Then open http://localhost:7860

## How it works

1. The frontend sends the English text and voice settings to `/api/analyze`.
2. The backend translates English to Simplified Chinese (or speaks Chinese directly if the input already contains Chinese).
3. `edge-tts` returns the full Chinese MP3 plus word-boundary timings.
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

This app needs a **long-running Python server** (it keeps a warm `edge-tts`
connection and a server-side cache), so static/serverless hosts like Vercel or
GitHub Pages cannot run it.

### Hugging Face Spaces (recommended, free, no card)

Docker Spaces now require a paid plan, but **Gradio Spaces are free for personal
accounts** (up to 2 on ZeroGPU). This repo is already set up for that:

1. Create a Space at <https://huggingface.co/new-space>:
   **SDK = Gradio**, **Hardware = CPU basic (free)**, then **Create Space**.
2. Push this repo to the Space:

   ```bash
   git remote add space https://huggingface.co/spaces/<USER>/<SPACE>
   git push space main
   ```

   The Space installs `requirements.txt`, runs `app.py`, and goes **Running**.

3. Your app is live at `https://<user>-<space>.hf.space` (health: `/api/health`).
   Free Spaces sleep after a while idle and wake on the next visit (first load
   then takes ~30s).

### Render

A `render.yaml` blueprint is provided. **New → Blueprint → pick the repo**, then
pick the **Free** instance type (only paid types ask for a card; this app fits
the free tier).

### Any Docker host / VPS

```bash
docker build -t yinzi .
docker run -p 7860:7860 yinzi
```

## License

MIT
