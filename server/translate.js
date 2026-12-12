'use strict';

const https = require('https');
const { translate: bingTranslate } = require('bing-translate-api');

function hasHan(s) {
  return /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/.test(s);
}

function httpGet(url, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
            '(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
          Accept: 'application/json, text/plain, */*',
        },
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Translation request timed out')));
    req.on('error', reject);
  });
}

async function viaBing(text) {
  const r = await bingTranslate(text, 'en', 'zh-Hans');
  const out = (r && r.translation ? r.translation : '').trim();
  if (!out) throw new Error('Empty Bing translation');
  if (!hasHan(out)) throw new Error('Bing returned non-Chinese text');
  return out;
}

async function viaMyMemory(text) {
  const q = encodeURIComponent(text);
  const url =
    `https://api.mymemory.translated.net/get?q=${q}` +
    `&langpair=en|zh-CN&de=yinzi.app%40gmail.com`;
  const { status, body } = await httpGet(url);
  if (status !== 200) throw new Error(`MyMemory returned ${status}`);
  const json = JSON.parse(body);
  if (json.responseStatus && Number(json.responseStatus) !== 200) {
    throw new Error(json.responseDetails || 'MyMemory failed');
  }
  const out = ((json.responseData && json.responseData.translatedText) || '').trim();
  if (!out) throw new Error('Empty MyMemory translation');
  if (!hasHan(out)) throw new Error('MyMemory returned non-Chinese text');
  return out;
}

/**
 * Translate English text to Simplified Chinese.
 * Tries Bing (Microsoft Translator) first, then MyMemory.
 * Every provider result is validated to contain actual Chinese characters so
 * we never speak romanized pinyin or a failed response.
 */
async function translateToChinese(text) {
  const providers = [
    ['Bing', viaBing],
    ['MyMemory', viaMyMemory],
  ];
  let lastErr;
  for (const [name, fn] of providers) {
    try {
      const translated = await fn(text);
      return { translated, provider: name };
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(`Translation failed: ${lastErr ? lastErr.message : 'unknown error'}`);
}

module.exports = { translateToChinese, hasHan };
