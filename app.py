#!/usr/bin/env python3
"""Yinzi backend for Hugging Face Spaces (Gradio SDK).

Serves the static frontend from ./public and the JSON API under /api, using the
same response shape as the Node server so public/app.js is unchanged.
"""

import asyncio
import base64
import hashlib
import json
import os
import re
from pathlib import Path

import edge_tts
import gradio as gr
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pypinyin import Style, lazy_pinyin, pinyin

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
CACHE_DIR = Path(os.environ.get("YINZI_CACHE_DIR", "/tmp/yinzi-cache"))
CACHE_DIR.mkdir(parents=True, exist_ok=True)

PORT = int(os.environ.get("PORT", 7860))
TICKS_PER_SEC = 1e7
HAN_RE = re.compile(r"[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]")
ALNUM_RE = re.compile(r"[a-zA-Z0-9]")
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
)

VOICES = [
    {"id": "zh-CN-XiaoxiaoNeural", "name": "Xiaoxiao", "gender": "Female", "style": "Warm / News"},
    {"id": "zh-CN-XiaoyiNeural", "name": "Xiaoyi", "gender": "Female", "style": "Lively / Cartoon"},
    {"id": "zh-CN-YunxiNeural", "name": "Yunxi", "gender": "Male", "style": "Sunshine / Novel"},
    {"id": "zh-CN-YunjianNeural", "name": "Yunjian", "gender": "Male", "style": "Passion / Sports"},
    {"id": "zh-CN-YunyangNeural", "name": "Yunyang", "gender": "Male", "style": "Professional / News"},
    {"id": "zh-CN-YunxiaNeural", "name": "Yunxia", "gender": "Male", "style": "Cute / Cartoon"},
    {"id": "zh-CN-liaoning-XiaobeiNeural", "name": "Xiaobei", "gender": "Female", "style": "Northeastern Dialect"},
    {"id": "zh-CN-shaanxi-XiaoniNeural", "name": "Xiaoni", "gender": "Female", "style": "Shaanxi Dialect"},
    {"id": "en-US-AvaMultilingualNeural", "name": "Ava", "gender": "Female", "style": "Conversational"},
    {"id": "en-US-EmmaMultilingualNeural", "name": "Emma", "gender": "Female", "style": "Conversational"},
    {"id": "en-US-AndrewMultilingualNeural", "name": "Andrew", "gender": "Male", "style": "Conversational"},
    {"id": "en-US-BrianMultilingualNeural", "name": "Brian", "gender": "Male", "style": "Conversational"},
]
VALID_VOICES = {v["id"] for v in VOICES}


def is_han(ch: str) -> bool:
    return bool(HAN_RE.match(ch))


def has_han(text: str) -> bool:
    return bool(HAN_RE.search(text))


def is_alnum(ch: str) -> bool:
    return bool(ALNUM_RE.match(ch))


def _signed(value: int, unit: str) -> str:
    return f"{'+' if value >= 0 else ''}{int(round(value))}{unit}"


async def translate_to_chinese(text: str) -> tuple[str, str]:
    """Try Edge (Bing) first, then MyMemory. Every result must contain Hanzi."""
    async with httpx.AsyncClient(timeout=15.0, headers={"User-Agent": UA}) as client:
        try:
            r = await client.post(
                "https://edge.microsoft.com/translate/translatetext",
                params={"from": "en", "to": "zh-Hans", "isEnterpriseClient": "false"},
                json=[text],
            )
            r.raise_for_status()
            out = (r.json()[0]["translations"][0]["text"] or "").strip()
            if out and has_han(out):
                return out, "Bing"
        except Exception:
            pass

        q = text
        r = await client.get(
            "https://api.mymemory.translated.net/get",
            params={"q": q, "langpair": "en|zh-CN", "de": "yinzi.app@gmail.com"},
        )
        r.raise_for_status()
        data = r.json()
        if data.get("responseStatus") and int(data["responseStatus"]) != 200:
            raise RuntimeError(data.get("responseDetails") or "MyMemory failed")
        out = (data.get("responseData", {}).get("translatedText") or "").strip()
        if not out or not has_han(out):
            raise RuntimeError("MyMemory returned non-Chinese text")
        return out, "MyMemory"


async def synthesize(text: str, voice: str, rate: int, pitch: int, volume: int) -> dict:
    communicate = edge_tts.Communicate(
        text,
        voice,
        rate=_signed(rate, "%"),
        pitch=_signed(pitch, "Hz"),
        volume=_signed(volume, "%"),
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
                {"text": chunk["text"], "offset": chunk["offset"], "duration": chunk["duration"]}
            )
    if not audio:
        raise RuntimeError("No audio returned")
    last_end = max((b["offset"] + b["duration"] for b in boundaries), default=0)
    return {
        "audio": base64.b64encode(bytes(audio)).decode("ascii"),
        "boundaries": boundaries,
        "duration": last_end / TICKS_PER_SEC if last_end else 0.0,
    }


def align_boundaries(text: str, boundaries: list[dict]) -> tuple[list[dict], list[dict]]:
    """Split engine word boundaries back onto individual characters.

    One boundary can cover several characters, so the span is divided evenly
    among them: every character gets its own audible slice of the sentence.
    """
    chars = list(text)
    char_info = [
        {"index": i, "char": ch, "isHan": is_han(ch), "start": None, "end": None, "wordIndex": None}
        for i, ch in enumerate(chars)
    ]

    words = []
    cursor = 0

    for b in boundaries:
        b_text = [c for c in b.get("text", "") if is_han(c) or is_alnum(c)]
        if not b_text:
            continue

        match_start = -1
        for i in range(cursor, len(chars)):
            if not char_info[i]["isHan"] and not is_alnum(chars[i]):
                continue
            ok = True
            k = i
            for bc in b_text:
                while k < len(chars) and not char_info[k]["isHan"] and not is_alnum(chars[k]):
                    k += 1
                if k >= len(chars) or chars[k] != bc:
                    ok = False
                    break
                k += 1
            if ok:
                match_start = i
                break

        if match_start == -1:
            continue

        start = b["offset"] / TICKS_PER_SEC
        end = (b["offset"] + b["duration"]) / TICKS_PER_SEC
        word_index = len(words)

        k = match_start
        counted = 0
        char_idx = []
        while k < len(chars) and counted < len(b_text):
            if char_info[k]["isHan"] or is_alnum(chars[k]):
                char_info[k]["wordIndex"] = word_index
                char_idx.append(k)
                counted += 1
            k += 1

        span = end - start
        n = len(char_idx)
        for i, ci in enumerate(char_idx):
            char_info[ci]["start"] = start + (span * i) / n
            char_info[ci]["end"] = start + (span * (i + 1)) / n

        words.append(
            {
                "index": word_index,
                "text": "".join(b_text),
                "start": start,
                "end": end,
                "charStart": char_idx[0],
                "charEnd": char_idx[-1],
            }
        )
        cursor = k

    return char_info, words


def build_pinyin(words: list[dict]) -> dict[int, dict]:
    """Per-word pinyin so polyphones are resolved from the spoken word."""
    result: dict[int, dict] = {}
    for w in words:
        text = w["text"]
        marked = lazy_pinyin(text, style=Style.TONE)
        numbered = lazy_pinyin(text, style=Style.TONE3, neutral_tone_with_five=True)
        initials = pinyin(text, style=Style.INITIALS, strict=False)
        finals = pinyin(text, style=Style.FINALS, strict=False)
        for j in range(min(len(text), len(marked))):
            idx = w["charStart"] + j
            py = marked[j]
            num = numbered[j] if j < len(numbered) else ""
            tone = 0
            if num and num[-1].isdigit():
                tone = int(num[-1])
                plain = num[:-1]
            else:
                plain = num
            if tone == 5:
                tone = 0
            result[idx] = {
                "pinyin": py,
                "pinyinNum": f"{plain}{tone}" if tone else plain,
                "initial": initials[j][0] if j < len(initials) and initials[j] else "",
                "final": finals[j][0] if j < len(finals) and finals[j] else "",
                "tone": tone,
            }
    return result


def cache_key(obj: dict) -> str:
    return hashlib.sha1(json.dumps(obj, sort_keys=True).encode("utf-8")).hexdigest()


app = FastAPI(title="Yinzi")


@app.get("/api/voices")
async def api_voices():
    return {"voices": VOICES}


@app.get("/api/health")
async def api_health():
    return {"ok": True}


@app.post("/api/analyze")
async def api_analyze(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}

    text = body.get("text")
    voice = body.get("voice") or "zh-CN-XiaoxiaoNeural"
    rate = int(body.get("rate") or 0)
    pitch = int(body.get("pitch") or 0)
    volume = int(body.get("volume") or 0)

    if not isinstance(text, str) or not text.strip():
        return JSONResponse({"error": "Please enter some English text."}, status_code=400)
    if len(text) > 500:
        return JSONResponse({"error": "Text is too long (max 500 characters)."}, status_code=400)
    if voice not in VALID_VOICES:
        return JSONResponse({"error": "Invalid voice."}, status_code=400)

    source = text.strip()
    key = cache_key({"input": source, "voice": voice, "rate": rate, "pitch": pitch, "volume": volume})
    cache_file = CACHE_DIR / f"{key}.json"

    if cache_file.exists():
        try:
            return json.loads(cache_file.read_text("utf-8"))
        except Exception:
            pass

    try:
        if has_han(source):
            chinese, provider = source, "direct"
        else:
            chinese, provider = await translate_to_chinese(source)

        tts = await synthesize(chinese, voice, rate, pitch, volume)
        char_info, words = align_boundaries(chinese, tts["boundaries"])
        py = build_pinyin(words)

        tokens = []
        for c in char_info:
            info = py.get(c["index"], {})
            tokens.append(
                {
                    **c,
                    "pinyin": info.get("pinyin", ""),
                    "pinyinNum": info.get("pinyinNum", ""),
                    "initial": info.get("initial", ""),
                    "final": info.get("final", ""),
                    "tone": info.get("tone", 0),
                }
            )

        result = {
            "english": source,
            "chinese": chinese,
            "provider": provider,
            "voice": voice,
            "rate": rate,
            "pitch": pitch,
            "volume": volume,
            "audio": tts["audio"],
            "duration": tts["duration"],
            "tokens": tokens,
            "words": words,
        }

        try:
            cache_file.write_text(json.dumps(result, ensure_ascii=False), "utf-8")
        except Exception:
            pass

        return result
    except Exception as exc:  # noqa: BLE001
        print("analyze error:", exc, flush=True)
        return JSONResponse({"error": str(exc) or "Synthesis failed."}, status_code=500)


demo = gr.Blocks(title="Yinzi")
with demo:
    gr.Markdown("## Yinzi\nOpen the app at the root URL to use it.")
gr.mount_gradio_app(app, demo, path="/gr")

app.mount("/", StaticFiles(directory=str(PUBLIC), html=True), name="static")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="info")
