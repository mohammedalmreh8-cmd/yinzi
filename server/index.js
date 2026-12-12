'use strict';

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { pinyin } = require('pinyin-pro');
const tts = require('./ttsService');
const { translateToChinese, hasHan } = require('./translate');

const app = express();
const PORT = process.env.PORT || 3000;

const CACHE_DIR = path.join(__dirname, '..', 'cache');
if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

const VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', name: 'Xiaoxiao', gender: 'Female', style: 'Warm / News' },
  { id: 'zh-CN-XiaoyiNeural', name: 'Xiaoyi', gender: 'Female', style: 'Lively / Cartoon' },
  { id: 'zh-CN-YunxiNeural', name: 'Yunxi', gender: 'Male', style: 'Sunshine / Novel' },
  { id: 'zh-CN-YunjianNeural', name: 'Yunjian', gender: 'Male', style: 'Passion / Sports' },
  { id: 'zh-CN-YunyangNeural', name: 'Yunyang', gender: 'Male', style: 'Professional / News' },
  { id: 'zh-CN-YunxiaNeural', name: 'Yunxia', gender: 'Male', style: 'Cute / Cartoon' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', name: 'Xiaobei', gender: 'Female', style: 'Northeastern Dialect' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', name: 'Xiaoni', gender: 'Female', style: 'Shaanxi Dialect' },
  { id: 'en-US-AvaMultilingualNeural', name: 'Ava', gender: 'Female', style: 'Conversational' },
  { id: 'en-US-EmmaMultilingualNeural', name: 'Emma', gender: 'Female', style: 'Conversational' },
  { id: 'en-US-AndrewMultilingualNeural', name: 'Andrew', gender: 'Male', style: 'Conversational' },
  { id: 'en-US-BrianMultilingualNeural', name: 'Brian', gender: 'Male', style: 'Conversational' },
];

const VALID_VOICES = new Set(VOICES.map((v) => v.id));

app.use(express.json({ limit: '1mb' }));
app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    setHeaders(res, filePath) {
      const ext = path.extname(filePath);
      if (ext === '.html') {
        res.setHeader('Cache-Control', 'no-cache');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      }
    },
  })
);

const TICKS_PER_SEC = 1e7;

function isHan(ch) {
  return /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/.test(ch);
}

function containsHan(text) {
  return hasHan(text);
}

/**
 * Align TTS word boundaries (which may group multiple characters) back onto
 * the original character positions so the UI can highlight and replay any
 * single character or word with the exact audio segment from the sentence.
 */
function alignBoundaries(text, boundaries) {
  const chars = Array.from(text);
  const charInfo = chars.map((ch, i) => ({
    index: i,
    char: ch,
    isHan: isHan(ch),
    start: null,
    end: null,
    wordIndex: null,
  }));

  const words = [];
  let cursor = 0;

  for (const b of boundaries) {
    const bText = Array.from(b.text || '').filter((c) => isHan(c) || /[a-zA-Z0-9]/.test(c));
    if (bText.length === 0) continue;

    let matchStart = -1;
    for (let i = cursor; i < chars.length; i++) {
      if (!charInfo[i].isHan && !/[a-zA-Z0-9]/.test(chars[i])) continue;
      let ok = true;
      let k = i;
      for (const bc of bText) {
        while (k < chars.length && !charInfo[k].isHan && !/[a-zA-Z0-9]/.test(chars[k])) k++;
        if (k >= chars.length || chars[k] !== bc) {
          ok = false;
          break;
        }
        k++;
      }
      if (ok) {
        matchStart = i;
        break;
      }
    }

    if (matchStart === -1) continue;

    const start = b.offset / TICKS_PER_SEC;
    const end = (b.offset + b.duration) / TICKS_PER_SEC;
    const wordIndex = words.length;

    let k = matchStart;
    let counted = 0;
    const charIdx = [];
    while (k < chars.length && counted < bText.length) {
      if (charInfo[k].isHan || /[a-zA-Z0-9]/.test(chars[k])) {
        charInfo[k].wordIndex = wordIndex;
        charIdx.push(k);
        counted++;
      }
      k++;
    }

    // A single word boundary can span several characters (e.g. "今天", "什么"),
    // and sometimes the engine lumps non-words together. Subdivide the span so
    // each character gets its own slice instead of the whole group's audio.
    const span = end - start;
    const n = charIdx.length;
    for (let i = 0; i < n; i++) {
      const ci = charIdx[i];
      charInfo[ci].start = start + (span * i) / n;
      charInfo[ci].end = start + (span * (i + 1)) / n;
    }

    words.push({
      index: wordIndex,
      text: bText.join(''),
      start,
      end,
      charStart: charIdx[0],
      charEnd: charIdx[charIdx.length - 1],
    });

    cursor = k;
  }

  return { charInfo, words };
}

const TONE_MAP = {
  ā: ['a', 1], á: ['a', 2], ǎ: ['a', 3], à: ['a', 4],
  ē: ['e', 1], é: ['e', 2], ě: ['e', 3], è: ['e', 4],
  ī: ['i', 1], í: ['i', 2], ǐ: ['i', 3], ì: ['i', 4],
  ō: ['o', 1], ó: ['o', 2], ǒ: ['o', 3], ò: ['o', 4],
  ū: ['u', 1], ú: ['u', 2], ǔ: ['u', 3], ù: ['u', 4],
  ǖ: ['ü', 1], ǘ: ['ü', 2], ǚ: ['ü', 3], ǜ: ['ü', 4],
};

function toNumbered(syllable) {
  let tone = 0;
  let plain = '';
  for (const ch of syllable) {
    if (TONE_MAP[ch]) {
      tone = TONE_MAP[ch][1];
      plain += TONE_MAP[ch][0];
    } else {
      plain += ch;
    }
  }
  return { plain, tone };
}

/**
 * Build per-character pinyin using TTS word segmentation, which yields far
 * better polyphone disambiguation than whole-sentence analysis.
 */
function buildPinyin(text, words) {
  const chars = Array.from(text);
  const result = chars.map(() => ({
    pinyin: '',
    pinyinNum: '',
    initial: '',
    final: '',
    tone: 0,
  }));

  for (const w of words) {
    const wordChars = Array.from(w.text);
    const detail = pinyin(w.text, { type: 'all' });
    for (let j = 0; j < wordChars.length; j++) {
      const idx = w.charStart + j;
      if (idx >= chars.length) break;
      const d = detail[j] || {};
      const py = d.pinyin || '';
      const { plain, tone } = toNumbered(py);
      result[idx] = {
        pinyin: py,
        pinyinNum: tone ? `${plain}${tone}` : plain,
        initial: d.initial || '',
        final: d.final || '',
        tone: d.num || tone || 0,
      };
    }
  }

  return result;
}

function cacheKey(obj) {
  return crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex');
}

app.get('/api/voices', (req, res) => {
  res.json({ voices: VOICES });
});

app.post('/api/analyze', async (req, res) => {
  try {
    const { text, voice = 'zh-CN-XiaoxiaoNeural', rate = 0, pitch = 0, volume = 0 } = req.body || {};

    if (typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'Please enter some English text.' });
    }
    if (text.length > 500) {
      return res.status(400).json({ error: 'Text is too long (max 500 characters).' });
    }
    if (!VALID_VOICES.has(voice)) {
      return res.status(400).json({ error: 'Invalid voice.' });
    }

    const input = text.trim();
    const key = cacheKey({ input, voice, rate, pitch, volume });
    const cacheFile = path.join(CACHE_DIR, `${key}.json`);

    let result;
    if (fs.existsSync(cacheFile)) {
      result = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    } else {
      // If the input already contains Chinese, speak it directly.
      // Otherwise translate English -> Simplified Chinese first.
      let chinese;
      let provider = 'direct';
      if (containsHan(input)) {
        chinese = input;
      } else {
        const t = await translateToChinese(input);
        chinese = t.translated;
        provider = t.provider;
      }

      const ttsResult = await tts.synthesize({
        text: chinese,
        voice,
        rate,
        pitch,
        volume,
      });

      const { charInfo, words } = alignBoundaries(chinese, ttsResult.boundaries);
      const py = buildPinyin(chinese, words);

      const tokens = charInfo.map((c) => ({
        ...c,
        pinyin: py[c.index]?.pinyin || '',
        pinyinNum: py[c.index]?.pinyinNum || '',
        initial: py[c.index]?.initial || '',
        final: py[c.index]?.final || '',
        tone: py[c.index]?.tone || 0,
      }));

      result = {
        english: input,
        chinese,
        provider,
        voice,
        rate,
        pitch,
        volume,
        audio: ttsResult.audio,
        duration: ttsResult.duration,
        tokens,
        words,
      };

      fs.writeFileSync(cacheFile, JSON.stringify(result));
    }

    res.json(result);
  } catch (err) {
    console.error('analyze error:', err);
    res.status(500).json({ error: err.message || 'Synthesis failed.' });
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Yinzi English-to-Chinese pronunciation app on http://0.0.0.0:${PORT}`);
});

function shutdown() {
  tts.stop();
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
