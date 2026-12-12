'use strict';

const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');

const WORKER = path.join(__dirname, 'tts_worker.py');

class TTSService {
  constructor() {
    this.proc = null;
    this.pending = new Map();
    this.ready = false;
    this.startPromise = null;
  }

  start() {
    if (this.startPromise) return this.startPromise;
    this.startPromise = new Promise((resolve, reject) => {
      const proc = spawn('python3', [WORKER], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = proc;

      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch (_) {
          return;
        }
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.ok) p.resolve(msg);
          else p.reject(new Error(msg.error || 'TTS error'));
        }
      });

      proc.stderr.on('data', (d) => {
        process.stderr.write(`[tts-worker] ${d}`);
      });

      proc.on('error', (err) => {
        this.ready = false;
        this.startPromise = null;
        reject(err);
      });

      proc.on('exit', (code) => {
        this.ready = false;
        this.startPromise = null;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error(`TTS worker exited (code ${code})`));
        }
        this.pending.clear();
      });

      // The worker is ready once the process is spawned; first request will
      // confirm liveness. Resolve immediately.
      this.ready = true;
      resolve();
    });
    return this.startPromise;
  }

  async ensureStarted() {
    if (!this.ready) await this.start();
  }

  async synthesize({ text, voice, rate = 0, pitch = 0, volume = 0 }) {
    await this.ensureStarted();
    const id = crypto.randomUUID();
    const payload = JSON.stringify({ id, text, voice, rate, pitch, volume }) + '\n';

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('TTS request timed out'));
      }, 30000);

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  stop() {
    if (this.proc) {
      try {
        this.proc.stdin.end();
        this.proc.kill();
      } catch (_) {}
    }
  }
}

module.exports = new TTSService();
