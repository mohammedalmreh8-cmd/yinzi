#!/usr/bin/env python3
"""
Chinese TTS worker.

Reads newline-delimited JSON requests from stdin and writes newline-delimited
JSON responses to stdout. One request per line:

  {"id": "...", "text": "...", "voice": "zh-CN-XiaoxiaoNeural",
   "rate": 0, "pitch": 0, "volume": 0}

Response:

  {"id": "...", "ok": true, "audio": "<base64 mp3>",
   "boundaries": [{"text": "...", "offset": 1000000, "duration": 3500000}, ...],
   "duration": 12.34}

Offsets and durations are in 100-nanosecond ticks (Edge convention).
"""

import asyncio
import base64
import json
import sys

import edge_tts


def _rate_str(v: int) -> str:
    return f"{'+' if v >= 0 else ''}{int(round(v))}%"


def _pitch_str(v: int) -> str:
    return f"{'+' if v >= 0 else ''}{int(round(v))}Hz"


def _volume_str(v: int) -> str:
    return f"{'+' if v >= 0 else ''}{int(round(v))}%"


async def handle(req: dict) -> dict:
    text = (req.get("text") or "").strip()
    if not text:
        return {"id": req.get("id"), "ok": False, "error": "Empty text"}

    voice = req.get("voice") or "zh-CN-XiaoxiaoNeural"
    rate = int(req.get("rate", 0))
    pitch = int(req.get("pitch", 0))
    volume = int(req.get("volume", 0))

    communicate = edge_tts.Communicate(
        text,
        voice,
        rate=_rate_str(rate),
        pitch=_pitch_str(pitch),
        volume=_volume_str(volume),
        boundary="WordBoundary",
    )

    audio = bytearray()
    boundaries = []
    async for chunk in communicate.stream():
        ctype = chunk.get("type")
        if ctype == "audio":
            audio.extend(chunk["data"])
        elif ctype == "WordBoundary":
            boundaries.append(
                {
                    "text": chunk["text"],
                    "offset": chunk["offset"],
                    "duration": chunk["duration"],
                }
            )

    if not audio:
        return {"id": req.get("id"), "ok": False, "error": "No audio returned"}

    last_end = 0
    for b in boundaries:
        last_end = max(last_end, b["offset"] + b["duration"])

    return {
        "id": req.get("id"),
        "ok": True,
        "audio": base64.b64encode(bytes(audio)).decode("ascii"),
        "boundaries": boundaries,
        "duration": last_end / 1e7 if last_end else 0.0,
    }


async def main() -> None:
    loop = asyncio.get_event_loop()
    while True:
        line = await loop.run_in_executor(None, sys.stdin.readline)
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        try:
            resp = await handle(req)
        except Exception as exc:  # noqa: BLE001
            resp = {"id": req.get("id"), "ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    asyncio.run(main())
