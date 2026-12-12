'use strict';

const $ = (sel) => document.querySelector(sel);

const state = {
  voices: [],
  data: null,
  audioBuffer: null,
  audioCtx: null,
  source: null,
  playing: null,
  rafId: null,
  startTime: 0,
  offset: 0,
  duration: 0,
  rate: 1,
};

/* ---------- Theme ---------- */
function initTheme() {
  const saved = localStorage.getItem('yinzi-theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme = saved || (prefersDark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', theme);
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('yinzi-theme', next);
}

/* ---------- Audio context ---------- */
function getCtx() {
  if (!state.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new Ctx();
  }
  if (state.audioCtx.state === 'suspended') state.audioCtx.resume();
  return state.audioCtx;
}

function base64ToArrayBuffer(b64) {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function decodeAudio(b64) {
  const ctx = getCtx();
  const arr = base64ToArrayBuffer(b64);
  return await ctx.decodeAudioData(arr);
}

/* ---------- Playback ---------- */
function stopPlayback() {
  if (state.source) {
    try {
      state.source.onended = null;
      state.source.stop();
    } catch (_) {}
    state.source = null;
  }
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  state.playing = null;
  document.querySelectorAll('.char-tile.active').forEach((el) => el.classList.remove('active'));
}

function playRange(start, end, { highlight = null } = {}) {
  if (!state.audioBuffer) return;
  stopPlayback();

  const ctx = getCtx();
  const src = ctx.createBufferSource();
  src.buffer = state.audioBuffer;
  src.connect(ctx.destination);

  const now = ctx.currentTime;
  const segDuration = Math.max(0, end - start);
  state.source = src;
  state.startTime = now;
  state.offset = start;
  state.duration = segDuration;
  state.playing = highlight;

  if (highlight) {
    const tile = document.querySelector(`.char-tile[data-index="${highlight}"]`);
    if (tile) {
      tile.classList.add('active', 'playing');
      setTimeout(() => tile.classList.remove('playing'), 600);
    }
  }

  src.start(now, start, segDuration);

  src.onended = () => {
    stopPlayback();
    updateProgress(0);
  };

  const tick = () => {
    const elapsed = ctx.currentTime - state.startTime;
    const p = Math.min(1, elapsed / segDuration);
    updateProgress(p);
    if (p < 1) state.rafId = requestAnimationFrame(tick);
  };
  state.rafId = requestAnimationFrame(tick);
}

function updateProgress(p) {
  const el = $('#progress');
  if (el) el.style.width = `${p * 100}%`;
}

/* ---------- Waveform ---------- */
function drawWaveform(buffer) {
  const wrap = $('#waveform');
  wrap.innerHTML = '';
  const data = buffer.getChannelData(0);
  const bars = 120;
  const blockSize = Math.floor(data.length / bars) || 1;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < bars; i++) {
    let sum = 0;
    const start = i * blockSize;
    for (let j = 0; j < blockSize; j += 8) {
      sum += Math.abs(data[start + j] || 0);
    }
    const avg = sum / (blockSize / 8);
    const bar = document.createElement('div');
    bar.className = 'bar';
    const h = Math.max(6, Math.min(100, avg * 220));
    bar.style.height = `${h}%`;
    frag.appendChild(bar);
  }
  wrap.appendChild(frag);
}

/* ---------- Render result ---------- */
function renderResult(data) {
  state.data = data;
  $('#result').hidden = false;
  $('#voicePill').textContent = voiceName(data.voice);
  $('#durationPill').textContent = `${data.duration.toFixed(1)}s`;
  $('#englishText').textContent = data.english || '';
  $('#chineseText').textContent = data.chinese || '';

  const strip = $('#charStrip');
  strip.innerHTML = '';
  const frag = document.createDocumentFragment();

  data.tokens.forEach((t) => {
    const tile = document.createElement('div');
    if (t.isHan) {
      tile.className = 'char-tile';
      tile.dataset.index = t.index;
      tile.innerHTML = `<span class="py">${escapeHtml(t.pinyin || '')}</span><span class="han">${escapeHtml(t.char)}</span>`;
      tile.addEventListener('click', () => {
        if (t.start == null || t.end == null) return;
        playRange(t.start, t.end, { highlight: t.index });
      });
    } else {
      tile.className = 'char-tile plain';
      tile.innerHTML = `<span class="han">${escapeHtml(t.char)}</span>`;
    }
    frag.appendChild(tile);
  });
  strip.appendChild(frag);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function voiceName(id) {
  const v = state.voices.find((x) => x.id === id);
  return v ? v.name : id;
}

/* ---------- API ---------- */
async function loadVoices() {
  try {
    const res = await fetch('/api/voices');
    const data = await res.json();
    state.voices = data.voices || [];
    const sel = $('#voiceSelect');
    sel.innerHTML = '';
    state.voices.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = `${v.name} · ${v.gender} · ${v.style}`;
      sel.appendChild(opt);
    });
  } catch (err) {
    console.error('Failed to load voices', err);
  }
}

async function analyze() {
  const text = $('#textInput').value.trim();
  const errBox = $('#errorBox');
  errBox.hidden = true;

  if (!text) {
    showError('Please enter some English text first.');
    return;
  }

  const btn = $('#speakBtn');
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span><span>Loading</span>';

  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        voice: $('#voiceSelect').value,
        rate: Number($('#rateRange').value),
        pitch: Number($('#pitchRange').value),
        volume: 0,
      }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Request failed');

    state.audioBuffer = await decodeAudio(data.audio);
    renderResult(data);
    drawWaveform(state.audioBuffer);
    updateProgress(0);

    // Auto play full sentence
    playRange(0, data.duration, {});
  } catch (err) {
    showError(err.message || 'Something went wrong.');
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}

function showError(msg) {
  const errBox = $('#errorBox');
  errBox.textContent = msg;
  errBox.hidden = false;
}

/* ---------- Download ---------- */
function downloadAudio() {
  if (!state.data) return;
  const a = document.createElement('a');
  a.href = `data:audio/mp3;base64,${state.data.audio}`;
  a.download = `yinzi-${Date.now()}.mp3`;
  a.click();
}

/* ---------- Init ---------- */
function init() {
  initTheme();
  loadVoices();

  $('#themeToggle').addEventListener('click', toggleTheme);
  $('#speakBtn').addEventListener('click', analyze);
  $('#clearBtn').addEventListener('click', () => {
    $('#textInput').value = '';
    updateCharCount();
    $('#result').hidden = true;
    stopPlayback();
    $('#textInput').focus();
  });

  $('#playAllBtn').addEventListener('click', () => {
    if (state.data) playRange(0, state.data.duration, {});
  });

  $('#downloadBtn').addEventListener('click', downloadAudio);

  const textInput = $('#textInput');
  textInput.addEventListener('input', updateCharCount);
  textInput.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') analyze();
  });

  $('#rateRange').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    state.rate = 1 + v / 100;
    $('#rateVal').textContent = `${state.rate.toFixed(1)}x`;
  });

  $('#pitchRange').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('#pitchVal').textContent = `${v >= 0 ? '+' : ''}${v} Hz`;
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('#textInput').value = chip.dataset.example;
      updateCharCount();
      analyze();
    });
  });

  updateCharCount();
}

function updateCharCount() {
  const len = Array.from($('#textInput').value).length;
  $('#charCount').textContent = len;
}

document.addEventListener('DOMContentLoaded', init);
