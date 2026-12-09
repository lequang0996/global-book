/**
 * Giọng đọc Piper (gói Pro): tạo âm thanh trên máy bằng src/workers/piper.worker.ts rồi phát qua Web Audio.
 * Mỗi ngôn ngữ đọc một giọng: tiếng Việt `ngochuyennew`, tiếng Anh `en_US-lessac-high` (file tải từ thư mục Voices trên Drive).
 */
import { signal } from '@preact/signals';
import { blobGet } from './db';
import PiperWorker from '../workers/piper.worker?worker';

export const PIPER_VOICES: Record<'vi' | 'en', string> = { vi: 'ngochuyennew', en: 'en_US-lessac-high' };
/** Giá trị ttsVoice trong Cài đặt nghĩa là "dùng giọng Piper của ngôn ngữ đang đọc". */
export const PIPER_VOICE_ID = -2;

/** Giọng đã tải về máy (tên giọng -> true). */
export const piperReady = signal<Record<string, boolean>>({});

export async function refreshPiperReady() {
  const r: Record<string, boolean> = {};
  for (const v of Object.values(PIPER_VOICES)) r[v] = !!(await blobGet(`voice:${v}:onnx`)) && !!(await blobGet(`voice:${v}:json`));
  piperReady.value = r;
}

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { res: (v: { audio: Float32Array; rate: number }) => void; rej: (e: Error) => void }>();

function w(): Worker {
  if (worker) return worker;
  worker = new PiperWorker();
  worker.onmessage = (e: MessageEvent) => {
    const d = e.data;
    const p = waiting.get(d.id);
    if (!p) return;
    waiting.delete(d.id);
    if (d.ok) p.res({ audio: d.audio, rate: d.rate });
    else p.rej(new Error(d.error));
  };
  worker.onerror = (e) => {
    for (const p of waiting.values()) p.rej(new Error(e.message || 'PIPER_WORKER'));
    waiting.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

export function synth(lang: 'vi' | 'en', text: string, speed: number): Promise<{ audio: Float32Array; rate: number }> {
  const id = ++seq;
  return new Promise((res, rej) => {
    waiting.set(id, { res, rej });
    w().postMessage({ type: 'synth', id, voice: PIPER_VOICES[lang], text, speed });
  });
}

// ---------------------------------------------------------------- phát
let ctx: AudioContext | null = null;
let cur: AudioBufferSourceNode | null = null;
let endCur: (() => void) | null = null;

/** Phát một đoạn âm thanh; xong (hoặc bị dừng) thì trả về. */
export function play(audio: Float32Array, rate: number): Promise<void> {
  stopAudio();
  if (!ctx) ctx = new AudioContext();
  void ctx.resume();
  const buf = ctx.createBuffer(1, Math.max(1, audio.length), rate);
  buf.copyToChannel(audio.length ? (audio as Float32Array<ArrayBuffer>) : new Float32Array(1), 0);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  cur = src;
  return new Promise((res) => {
    endCur = res;
    src.onended = () => {
      if (cur === src) cur = null;
      endCur = null;
      res();
    };
    src.start();
  });
}

export function stopAudio() {
  const s = cur;
  cur = null;
  if (s) {
    s.onended = null;
    try {
      s.stop();
    } catch {
      /* đã dừng */
    }
  }
  const e = endCur;
  endCur = null;
  e?.();
}
