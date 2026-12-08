/// <reference lib="webworker" />
/**
 * Chạy model LAC (2 lớp BiGRU + FC + CRF trên từng ký tự) giống vbook, hoàn toàn trên máy.
 * Chuyển từ bản NumPy tham khảo (vbook_lac.py). Trọng số lấy từ analyzer.zip đã lưu trong IndexedDB.
 */
import { db } from '../core/db';

const EMB = 128, HID = 128, TAGS = 59, G = 384;
const SENT_SPLIT = new Set('\n!?。！？');
const HAN_RE = /^[㐀-䶿一-鿿豈-﫿]+$/;

interface Model {
  emb: Float32Array;
  w1: Float32Array[]; u1: Float32Array[]; b1: Float32Array[];
  w2: Float32Array[]; u2: Float32Array[]; b2: Float32Array[];
  fc: Float32Array; fcb: Float32Array; trans: Float32Array;
  ch2id: Map<number, number>;
  oov: number;
  id2label: string[];
  titles: Set<string>;
}

let model: Model | null = null;

async function load(): Promise<Model> {
  if (model) return model;
  const d = await db();
  const w = await d.get('blobs', 'lac:weights');
  if (!w || !(w.data instanceof ArrayBuffer)) throw new Error('LAC_MISSING');
  const raw = new Float32Array(w.data);
  let off = 0;
  const take = (n: number) => {
    const a = raw.subarray(off, off + n);
    off += n;
    return a;
  };
  const emb = take(7452672);
  const w1 = [take(G * EMB), take(G * EMB)];
  const u1 = [take(G * HID), take(G * HID)];
  const b1 = [take(2 * G), take(2 * G)];
  const w2 = [take(G * 256), take(G * 256)];
  const u2 = [take(G * HID), take(G * HID)];
  const b2 = [take(2 * G), take(2 * G)];
  const fc = take(256 * TAGS); // [256][TAGS]
  const fcb = take(TAGS);
  const trans = take(TAGS * TAGS); // [prev][cur]
  if (off !== raw.length) throw new Error(`LAC weights size mismatch ${off}/${raw.length}`);

  const txt = async (k: string) => {
    const b = await d.get('blobs', k);
    return b && typeof b.data === 'string' ? b.data : '';
  };
  const word2id = new Map<string, number>();
  for (const line of (await txt('lac:word')).split(/\r?\n/)) {
    const p = line.indexOf('\t');
    if (p > 0) word2id.set(line.slice(p + 1), parseInt(line.slice(0, p), 10));
  }
  const oov = word2id.get('OOV') ?? 0;
  const id2label: string[] = [];
  for (const line of (await txt('lac:tag')).split(/\r?\n/)) {
    const p = line.indexOf('\t');
    if (p > 0) id2label[parseInt(line.slice(0, p), 10)] = line.slice(p + 1);
  }
  const ch2id = new Map<number, number>();
  for (const [wd, i] of word2id) if ([...wd].length === 1) ch2id.set(wd.codePointAt(0)!, i);
  for (const line of (await txt('lac:q2b')).split(/\r?\n/)) {
    const p = line.indexOf('\t');
    if (p < 0) continue;
    const a = line.slice(0, p), b = line.slice(p + 1);
    if ([...a].length === 1 && [...b].length === 1) ch2id.set(a.codePointAt(0)!, word2id.get(b) ?? oov);
  }
  const titles = new Set<string>();
  for (const line of (await txt('lac:nhanxung')).split(/\r?\n/)) {
    const p = line.indexOf('=');
    if (p > 0) titles.add(line.slice(0, p));
  }
  model = { emb, w1, u1, b1, w2, u2, b2, fc, fcb, trans, ch2id, oov, id2label, titles };
  return model;
}

const sig = (x: number) => 1 / (1 + Math.exp(-x));

/** GRU một chiều. x: [T][inDim] -> out: [T][HID] (ghi vào out với stride outStride, offset outOff). */
function gru(x: Float32Array, T: number, inDim: number, w: Float32Array, u: Float32Array, b: Float32Array, reverse: boolean, out: Float32Array, outStride: number, outOff: number) {
  const xw = new Float32Array(G);
  const uh = new Float32Array(G);
  const h = new Float32Array(HID);
  for (let s = 0; s < T; s++) {
    const t = reverse ? T - 1 - s : s;
    const xo = t * inDim;
    for (let g = 0; g < G; g++) {
      let acc = b[g];
      const wo = g * inDim;
      for (let i = 0; i < inDim; i++) acc += x[xo + i] * w[wo + i];
      xw[g] = acc;
      let acc2 = 0;
      const uo = g * HID;
      for (let k = 0; k < HID; k++) acc2 += h[k] * u[uo + k];
      uh[g] = acc2;
    }
    for (let k = 0; k < HID; k++) {
      const z = sig(xw[k] + uh[k] + b[G + k]);
      const r = sig(xw[HID + k] + uh[HID + k] + b[G + HID + k]);
      const c = Math.tanh(xw[2 * HID + k] + r * (uh[2 * HID + k] + b[G + 2 * HID + k]));
      h[k] = z * h[k] + (1 - z) * c;
      out[t * outStride + outOff + k] = h[k];
    }
  }
}

function labels(m: Model, text: string): string[] {
  const chars = [...text];
  const T = chars.length;
  if (!T) return [];
  const x = new Float32Array(T * EMB);
  for (let t = 0; t < T; t++) {
    const id = m.ch2id.get(chars[t].codePointAt(0)!) ?? m.oov;
    x.set(m.emb.subarray(id * EMB, id * EMB + EMB), t * EMB);
  }
  const h1 = new Float32Array(T * 256);
  gru(x, T, EMB, m.w1[0], m.u1[0], m.b1[0], false, h1, 256, 0);
  gru(x, T, EMB, m.w1[1], m.u1[1], m.b1[1], true, h1, 256, HID);
  const h2 = new Float32Array(T * 256);
  gru(h1, T, 256, m.w2[0], m.u2[0], m.b2[0], false, h2, 256, 0);
  gru(h1, T, 256, m.w2[1], m.u2[1], m.b2[1], true, h2, 256, HID);
  const logits = new Float32Array(T * TAGS);
  for (let t = 0; t < T; t++) {
    for (let c = 0; c < TAGS; c++) {
      let acc = m.fcb[c];
      for (let j = 0; j < 256; j++) acc += h2[t * 256 + j] * m.fc[j * TAGS + c];
      logits[t * TAGS + c] = acc;
    }
  }
  // Viterbi
  let score = logits.slice(0, TAGS);
  const back = new Int16Array(T * TAGS);
  for (let t = 1; t < T; t++) {
    const next = new Float32Array(TAGS);
    for (let c = 0; c < TAGS; c++) {
      let best = -Infinity, bi = 0;
      for (let p = 0; p < TAGS; p++) {
        const v = score[p] + m.trans[p * TAGS + c];
        if (v > best) {
          best = v;
          bi = p;
        }
      }
      back[t * TAGS + c] = bi;
      next[c] = best + logits[t * TAGS + c];
    }
    score = next;
  }
  const path = new Int16Array(T);
  let bi = 0;
  for (let c = 1; c < TAGS; c++) if (score[c] > score[bi]) bi = c;
  path[T - 1] = bi;
  for (let t = T - 2; t >= 0; t--) path[t] = back[(t + 1) * TAGS + path[t + 1]];
  return Array.from(path, (p) => m.id2label[p] || 'n-B');
}

function group(text: string, labs: string[]): [string, string][] {
  const out: [string, string][] = [];
  let cur = '', kind = '';
  const chars = [...text];
  chars.forEach((ch, i) => {
    const tg = labs[i];
    const k = tg.includes('-') ? tg.slice(0, tg.lastIndexOf('-')) : tg;
    if (tg.endsWith('-I') && cur) cur += ch;
    else {
      if (cur) out.push([cur, kind]);
      cur = ch;
      kind = k;
    }
  });
  if (cur) out.push([cur, kind]);
  return out;
}

async function tagChapter(lines: string[], maxLen: number): Promise<Record<string, Record<string, number>>> {
  const m = await load();
  const text = lines.map((l) => l.trim()).filter(Boolean).join('\n');
  const sents: string[] = [];
  let start = 0;
  const chars = [...text];
  let buf = '';
  for (let i = 0; i < chars.length; i++) {
    buf += chars[i];
    if (SENT_SPLIT.has(chars[i])) {
      sents.push(buf);
      buf = '';
      start = i + 1;
    }
  }
  if (buf) sents.push(buf);
  void start;
  const found: Record<string, Record<string, number>> = {};
  for (const s of sents) {
    if (!s.trim()) continue;
    for (const [w0, kind] of group(s, labels(m, s))) {
      const w = w0.trim();
      if (!w || !['PER', 'LOC', 'ORG'].includes(kind)) continue;
      if ([...w].length > maxLen || !HAN_RE.test(w) || m.titles.has(w)) continue;
      const d = (found[w] ||= {});
      d[kind] = (d[kind] || 0) + 1;
    }
  }
  return found;
}

self.onmessage = async (e: MessageEvent<{ id: number; lines: string[]; maxLen: number }>) => {
  const { id, lines, maxLen } = e.data;
  try {
    const res = await tagChapter(lines, maxLen);
    postMessage({ id, ok: true, res });
  } catch (err) {
    postMessage({ id, ok: false, error: (err as Error).message || String(err) });
  }
};
