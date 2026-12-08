/**
 * Model LAC của vbook (2 lớp BiGRU + FC + CRF, gán nhãn trên TỪNG KÝ TỰ), chạy hoàn toàn trên máy.
 * Chuyển đúng từ bản tham chiếu `vbook_lac.py` (công cụ Quick Translate Me):
 *  - tách câu tại \n ! ? 。 ！ ？ (giữ dấu tách ở cuối câu), không tiền tách từ, không đổi giản thể
 *  - gộp nhãn `-I` vào cụm trước, lấy cụm PER / LOC / ORG / TIME
 *  - mỗi chương: cụm ≤ 8 chữ, toàn chữ Hán, không phải chức danh/xưng hô (nhanxung.txt)
 * Module thuần (không IndexedDB/DOM) để chạy được trong worker lẫn trong Node (kiểm tra với đáp án).
 */

const EMB = 128;
const HID = 128;
const TAGS = 59;
const G = 3 * HID; // 384: z | r | h~
const SENT_SPLIT = new Set(['\n', '!', '?', '。', '！', '？']);
export const STORE_MAX_LEN = 8;
const HAN_RE = /^[㐀-䶿一-鿿\u{20000}-\u{2ebef}]+$/u;
const KEEP = new Set(['PER', 'LOC', 'ORG', 'TIME']);
const f32 = Math.fround;

export interface LacFiles {
  weights: ArrayBuffer;
  word: string; // model/word.dic   id \t chữ
  tag: string; // model/tag.dic    id \t nhãn
  q2b: string; // model/q2b.dic    chữ toàn khổ \t chữ thường
  nhanxung: string; // nhanxung.txt     chức danh=...
}

/** {cụm: {loại: số lần}} — thứ tự khoá loại = thứ tự gặp lần đầu trong chương (quyết định "loại đầu tiên"). */
export type ChapterEnts = Record<string, Record<string, number>>;

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Nhân ma trận bằng WebAssembly SIMD (f32x4, cộng dồn float32 như BLAS của NumPy).
 * gemv(w, x, out, rows, cols, bias) và gemm(..., T, xStride, outStride); con trỏ tính bằng byte; cols chia hết cho 16.
 * Nguồn: scripts/wasm/gemv.wat (biên dịch bằng wabt).
 */
const GEMV_WASM = 'AGFzbQEAAAABFgJgBn9/f39/fwBgCX9/f39/f39/fwADAwIAAQUDAQBABxUDA21lbQIABGdlbXYAAARnZW1tAAEKkAMC2AIDBX8EewF9IARBAnQhCkEAIQYCQANAIAYgA08NASAAIAYgCmxqIQggASEJ/QwAAAAAAAAAAAAAAAAAAAAAIQv9DAAAAAAAAAAAAAAAAAAAAAAhDP0MAAAAAAAAAAAAAAAAAAAAACEN/QwAAAAAAAAAAAAAAAAAAAAAIQ5BACEHAkADQCAHIApPDQEgCyAI/QAEACAJ/QAEAP3mAf3kASELIAwgCP0ABBAgCf0ABBD95gH95AEhDCANIAj9AAQgIAn9AAQg/eYB/eQBIQ0gDiAI/QAEMCAJ/QAEMP3mAf3kASEOIAhBwABqIQggCUHAAGohCSAHQcAAaiEHDAALCyALIAz95AEgDSAO/eQB/eQBIQsgC/0fACAL/R8BkiAL/R8CIAv9HwOSkiEPIAUEQCAPIAUgBkECdGoqAgCSIQ8LIAIgBkECdGogDzgCACAGQQFqIQYMAAsLCzQBAX8CQANAIAkgBk8NASAAIAEgCSAHbGogAiAJIAhsaiADIAQgBRAAIAlBAWohCQwACwsL';

interface Kernel {
  mem: WebAssembly.Memory;
  gemv: (w: number, x: number, out: number, rows: number, cols: number, bias: number) => void;
  gemm: (w: number, x: number, out: number, rows: number, cols: number, bias: number, T: number, xStride: number, outStride: number) => void;
}

function loadKernel(): Kernel | null {
  try {
    if (typeof WebAssembly === 'undefined') return null;
    const bin = typeof atob === 'function' ? Uint8Array.from(atob(GEMV_WASM), (c) => c.charCodeAt(0)) : new Uint8Array((globalThis as any).Buffer.from(GEMV_WASM, 'base64'));
    const inst = new WebAssembly.Instance(new WebAssembly.Module(bin), {});
    const e = inst.exports as any;
    return { mem: e.mem, gemv: e.gemv, gemm: e.gemm };
  } catch {
    return null; // trình duyệt không hỗ trợ SIMD -> dùng bản JS
  }
}

function lines(s: string): string[] {
  return s.replace(/^﻿/, '').split(/\r\n|\n|\r/);
}

export class LacModel {
  private emb: Float32Array;
  private w1: Float32Array[];
  private u1: Float32Array[];
  private b1: Float32Array[];
  private w2: Float32Array[];
  private u2: Float32Array[];
  private b2: Float32Array[];
  private fcT: Float32Array; // [TAGS][256]
  private fcb: Float32Array;
  private trans: Float32Array; // [prev][cur]
  private ch2id = new Map<number, number>();
  private oov: number;
  private id2label: string[] = [];
  readonly titles = new Set<string>();
  /** Chiếu đầu vào lớp 1 chỉ phụ thuộc id chữ: nhớ lại cho mỗi chữ đã gặp (2 chiều × 384). */
  private xw1Cache = new Map<number, Float32Array>();

  constructor(f: LacFiles, opts: { simd?: boolean } = {}) {
    const raw = new Float32Array(f.weights);
    let off = 0;
    const take = (n: number) => {
      const a = raw.subarray(off, off + n);
      off += n;
      return a;
    };
    this.emb = take(7452672);
    this.w1 = [take(G * EMB), take(G * EMB)];
    this.u1 = [take(G * HID), take(G * HID)];
    this.b1 = [take(2 * G), take(2 * G)];
    this.w2 = [take(G * 256), take(G * 256)];
    this.u2 = [take(G * HID), take(G * HID)];
    this.b2 = [take(2 * G), take(2 * G)];
    const fc = take(256 * TAGS); // [256][TAGS]
    this.fcT = new Float32Array(TAGS * 256);
    for (let j = 0; j < 256; j++) for (let c = 0; c < TAGS; c++) this.fcT[c * 256 + j] = fc[j * TAGS + c];
    this.fcb = take(TAGS);
    this.trans = take(TAGS * TAGS);
    if (off !== raw.length) throw new Error(`LAC weights size mismatch ${off}/${raw.length}`);

    const word2id = new Map<string, number>();
    for (const line of lines(f.word)) {
      const p = line.indexOf('\t');
      if (p >= 0) word2id.set(line.slice(p + 1), parseInt(line.slice(0, p), 10));
    }
    this.oov = word2id.get('OOV') ?? 0;
    for (const line of lines(f.tag)) {
      const p = line.indexOf('\t');
      if (p >= 0) this.id2label[parseInt(line.slice(0, p), 10)] = line.slice(p + 1);
    }
    for (const [w, i] of word2id) {
      const cps = [...w];
      if (cps.length === 1) this.ch2id.set(cps[0].codePointAt(0)!, i);
    }
    for (const line of lines(f.q2b)) {
      const p = line.indexOf('\t');
      if (p < 0) continue;
      const a = [...line.slice(0, p)], b = line.slice(p + 1);
      if (a.length === 1 && [...b].length === 1) this.ch2id.set(a[0].codePointAt(0)!, word2id.get(b) ?? this.oov);
    }
    for (const line of lines(f.nhanxung)) {
      const p = line.indexOf('=');
      if (p >= 0) this.titles.add(line.slice(0, p));
    }
    if (opts.simd !== false) this.initKernel();
  }

  // ------------------------------------------------------------------ WebAssembly SIMD
  private k: Kernel | null = null;
  /** vị trí (tính theo số float) của ma trận trong bộ nhớ wasm */
  private P = { w1: [0, 0], u1: [0, 0], w2: [0, 0], u2: [0, 0], bi1: [0, 0], bi2: [0, 0], fcT: 0, fcb: 0, h: 0, uh: 0, emb: 0, xw: 0, h1: 0, xw2: 0, h2: 0, lg: 0 };
  private scratch = 0;
  private cap = -1;

  get simd(): boolean {
    return !!this.k;
  }

  private initKernel() {
    const k = loadKernel();
    if (!k) return;
    let at = 0;
    const parts: [Float32Array, (o: number) => void][] = [];
    const put = (a: Float32Array, set: (o: number) => void) => {
      parts.push([a, set]);
      set(at);
      at += Math.ceil(a.length / 4) * 4; // căn 16 byte
    };
    for (let d = 0; d < 2; d++) {
      put(this.w1[d], (o) => (this.P.w1[d] = o));
      put(this.u1[d], (o) => (this.P.u1[d] = o));
      put(this.w2[d], (o) => (this.P.w2[d] = o));
      put(this.u2[d], (o) => (this.P.u2[d] = o));
      put(this.b1[d].subarray(0, G), (o) => (this.P.bi1[d] = o));
      put(this.b2[d].subarray(0, G), (o) => (this.P.bi2[d] = o));
    }
    put(this.fcT, (o) => (this.P.fcT = o));
    put(this.fcb, (o) => (this.P.fcb = o));
    this.scratch = at;
    this.k = k;
    this.ensure(64);
    const F = new Float32Array(k.mem.buffer);
    let o = 0;
    for (const [a] of parts) {
      F.set(a, o);
      o += Math.ceil(a.length / 4) * 4;
    }
  }

  /** Bảo đảm vùng nhớ tạm đủ cho câu dài T chữ. */
  private ensure(T: number) {
    if (T <= this.cap) return;
    const cap = Math.max(T, 256, this.cap * 2);
    const P = this.P;
    let at = this.scratch;
    const take = (n: number) => {
      const o = at;
      at += Math.ceil(n / 4) * 4;
      return o;
    };
    P.h = take(HID);
    P.uh = take(G);
    P.emb = take(EMB);
    P.xw = take(cap * 2 * G);
    P.h1 = take(cap * 256);
    P.xw2 = take(cap * 2 * G);
    P.h2 = take(cap * 256);
    P.lg = take(cap * TAGS);
    const need = Math.ceil((at * 4) / 65536);
    const have = this.k!.mem.buffer.byteLength / 65536;
    if (need > have) this.k!.mem.grow(need - have);
    this.cap = cap;
  }

  private xw1Simd(id: number): Float32Array {
    let v = this.xw1Cache.get(id);
    if (v) return v;
    const k = this.k!, P = this.P;
    const F = new Float32Array(k.mem.buffer);
    F.set(this.emb.subarray(id * EMB, id * EMB + EMB), P.emb);
    v = new Float32Array(2 * G);
    for (let d = 0; d < 2; d++) {
      k.gemv(P.w1[d] * 4, P.emb * 4, P.uh * 4, G, EMB, P.bi1[d] * 4);
      v.set(F.subarray(P.uh, P.uh + G), d * G);
    }
    if (this.xw1Cache.size > 20000) this.xw1Cache.clear();
    this.xw1Cache.set(id, v);
    return v;
  }

  /** GRU một chiều trên bộ nhớ wasm: xw tại xwOff (stride 2G), ghi h vào out (stride 256) + outOff. */
  private gruSimd(F: Float32Array, xwOff: number, T: number, uPtr: number, b: Float32Array, reverse: boolean, out: number, outOff: number) {
    const k = this.k!, P = this.P, h = P.h, uh = P.uh;
    F.fill(0, h, h + HID);
    for (let s = 0; s < T; s++) {
      const t = reverse ? T - 1 - s : s;
      k.gemv(uPtr * 4, h * 4, uh * 4, G, HID, 0);
      const xo = xwOff + t * 2 * G;
      for (let j = 0; j < HID; j++) {
        const z = f32(sigmoid(f32(f32(F[xo + j] + F[uh + j]) + b[G + j])));
        const r = f32(sigmoid(f32(f32(F[xo + HID + j] + F[uh + HID + j]) + b[G + HID + j])));
        const c = f32(Math.tanh(f32(F[xo + 2 * HID + j] + f32(r * f32(F[uh + 2 * HID + j] + b[G + 2 * HID + j])))));
        F[h + j] = f32(f32(z * F[h + j]) + f32(f32(1 - z) * c));
      }
      F.copyWithin(out + t * 256 + outOff, h, h + HID);
    }
  }

  private logitsSimd(chars: string[]): Float32Array {
    const T = chars.length;
    this.ensure(T);
    const k = this.k!, P = this.P;
    for (let t = 0; t < T; t++) this.xw1Simd(this.ch2id.get(chars[t].codePointAt(0)!) ?? this.oov);
    const F = new Float32Array(k.mem.buffer);
    for (let t = 0; t < T; t++) F.set(this.xw1Cache.get(this.ch2id.get(chars[t].codePointAt(0)!) ?? this.oov)!, P.xw + t * 2 * G);
    this.gruSimd(F, P.xw, T, P.u1[0], this.b1[0], false, P.h1, 0);
    this.gruSimd(F, P.xw + G, T, P.u1[1], this.b1[1], true, P.h1, HID);
    for (let d = 0; d < 2; d++) k.gemm(P.w2[d] * 4, P.h1 * 4, (P.xw2 + d * G) * 4, G, 256, P.bi2[d] * 4, T, 256 * 4, 2 * G * 4);
    this.gruSimd(F, P.xw2, T, P.u2[0], this.b2[0], false, P.h2, 0);
    this.gruSimd(F, P.xw2 + G, T, P.u2[1], this.b2[1], true, P.h2, HID);
    k.gemm(P.fcT * 4, P.h2 * 4, P.lg * 4, TAGS, 256, P.fcb * 4, T, 256 * 4, TAGS * 4);
    return F.slice(P.lg, P.lg + T * TAGS);
  }

  /** xw = emb[id] · W1ᵀ + b_in cho cả 2 chiều (float32 như NumPy). */
  private xw1(id: number): Float32Array {
    let v = this.xw1Cache.get(id);
    if (v) return v;
    v = new Float32Array(2 * G);
    const eo = id * EMB;
    for (let d = 0; d < 2; d++) {
      const w = this.w1[d], b = this.b1[d];
      for (let g = 0; g < G; g++) {
        let acc = 0;
        const wo = g * EMB;
        for (let i = 0; i < EMB; i++) acc += this.emb[eo + i] * w[wo + i];
        v[d * G + g] = f32(f32(acc) + b[g]);
      }
    }
    if (this.xw1Cache.size > 20000) this.xw1Cache.clear();
    this.xw1Cache.set(id, v);
    return v;
  }

  /**
   * Một chiều GRU. xw: [T][G] (đã cộng bias đầu vào), viết h vào out[t*256 + outOff ..].
   * Công thức đúng như vbook_lac._gru_fwd: z, r, h~ = tanh(xw_h + r*(U_h h + b_h)), h = z*h + (1-z)*h~.
   */
  private gru(xw: Float32Array, xwStride: number, xwOff: number, T: number, u: Float32Array, b: Float32Array, reverse: boolean, out: Float32Array, outOff: number) {
    const h = new Float32Array(HID);
    const uh = new Float32Array(G);
    for (let s = 0; s < T; s++) {
      const t = reverse ? T - 1 - s : s;
      for (let g = 0; g < G; g++) {
        let acc = 0;
        const uo = g * HID;
        for (let k = 0; k < HID; k++) acc += h[k] * u[uo + k];
        uh[g] = acc;
      }
      const xo = t * xwStride + xwOff;
      for (let k = 0; k < HID; k++) {
        const z = f32(sigmoid(f32(f32(xw[xo + k] + uh[k]) + b[G + k])));
        const r = f32(sigmoid(f32(f32(xw[xo + HID + k] + uh[HID + k]) + b[G + HID + k])));
        const c = f32(Math.tanh(f32(xw[xo + 2 * HID + k] + f32(r * f32(uh[2 * HID + k] + b[G + 2 * HID + k])))));
        h[k] = f32(f32(z * h[k]) + f32(f32(1 - z) * c));
      }
      out.set(h, t * 256 + outOff);
    }
  }

  /** Nhãn từng ký tự của một câu. */
  labels(text: string): string[] {
    const chars = [...text];
    const T = chars.length;
    if (!T) return [];
    return this.viterbi(this.k ? this.logitsSimd(chars) : this.logitsJs(chars), T);
  }

  private logitsJs(chars: string[]): Float32Array {
    const T = chars.length;
    // lớp 1: chiếu đầu vào lấy từ bộ nhớ theo id chữ
    const xw = new Float32Array(T * 2 * G);
    for (let t = 0; t < T; t++) xw.set(this.xw1(this.ch2id.get(chars[t].codePointAt(0)!) ?? this.oov), t * 2 * G);
    const h1 = new Float32Array(T * 256);
    this.gru(xw, 2 * G, 0, T, this.u1[0], this.b1[0], false, h1, 0);
    this.gru(xw, 2 * G, G, T, this.u1[1], this.b1[1], true, h1, HID);
    // lớp 2: chiếu đầu vào từ h1 (256 chiều)
    const xw2 = new Float32Array(T * 2 * G);
    for (let d = 0; d < 2; d++) {
      const w = this.w2[d], b = this.b2[d];
      for (let t = 0; t < T; t++) {
        const xo = t * 256;
        for (let g = 0; g < G; g++) {
          let acc = 0;
          const wo = g * 256;
          for (let i = 0; i < 256; i++) acc += h1[xo + i] * w[wo + i];
          xw2[t * 2 * G + d * G + g] = f32(f32(acc) + b[g]);
        }
      }
    }
    const h2 = new Float32Array(T * 256);
    this.gru(xw2, 2 * G, 0, T, this.u2[0], this.b2[0], false, h2, 0);
    this.gru(xw2, 2 * G, G, T, this.u2[1], this.b2[1], true, h2, HID);
    // FC
    const logits = new Float32Array(T * TAGS);
    for (let t = 0; t < T; t++) {
      const ho = t * 256;
      for (let c = 0; c < TAGS; c++) {
        let acc = 0;
        const fo = c * 256;
        for (let j = 0; j < 256; j++) acc += h2[ho + j] * this.fcT[fo + j];
        logits[t * TAGS + c] = f32(f32(acc) + this.fcb[c]);
      }
    }
    return logits;
  }

  /** CRF Viterbi (argmax lấy chỉ số đầu tiên khi bằng nhau, như np.argmax) */
  private viterbi(logits: Float32Array, T: number): string[] {
    const score = logits.slice(0, TAGS);
    const back = new Int16Array(T * TAGS);
    const next = new Float32Array(TAGS);
    for (let t = 1; t < T; t++) {
      for (let c = 0; c < TAGS; c++) {
        let best = -Infinity, bi = 0;
        for (let p = 0; p < TAGS; p++) {
          const v = f32(score[p] + this.trans[p * TAGS + c]);
          if (v > best) {
            best = v;
            bi = p;
          }
        }
        back[t * TAGS + c] = bi;
        next[c] = f32(best + logits[t * TAGS + c]);
      }
      score.set(next);
    }
    const path = new Int16Array(T);
    let bi = 0;
    for (let c = 1; c < TAGS; c++) if (score[c] > score[bi]) bi = c;
    path[T - 1] = bi;
    for (let t = T - 2; t >= 0; t--) path[t] = back[(t + 1) * TAGS + path[t + 1]];
    return Array.from(path, (p) => this.id2label[p] ?? 'n-B');
  }

  /** Gộp nhãn thành cụm (vbook_lac._group). */
  static group(text: string, labs: string[]): [string, string][] {
    const out: [string, string][] = [];
    let cur = '', kind = '';
    const chars = [...text];
    for (let i = 0; i < chars.length; i++) {
      const tg = labs[i];
      const k = tg.includes('-') ? tg.slice(0, tg.lastIndexOf('-')) : tg;
      if (tg.endsWith('-I') && cur) cur += chars[i];
      else {
        if (cur) out.push([cur, kind]);
        cur = chars[i];
        kind = k;
      }
    }
    if (cur) out.push([cur, kind]);
    return out;
  }

  /** Các cụm PER/LOC/ORG/TIME theo đúng cách vbook tách câu (vbook_lac.tag_text). */
  tagText(text: string): [string, string][] {
    const sents: string[] = [];
    let buf = '';
    for (const ch of text) {
      buf += ch;
      if (SENT_SPLIT.has(ch)) {
        sents.push(buf);
        buf = '';
      }
    }
    if (buf) sents.push(buf);
    const out: [string, string][] = [];
    for (const s of sents) {
      if (!s) continue;
      for (const [w0, kind] of LacModel.group(s, this.labels(s))) {
        const w = w0.trim();
        if (w && KEEP.has(kind)) out.push([w, kind]);
      }
    }
    return out;
  }
}

/** Python str.strip() (khoảng trắng Unicode) */
const pyStrip = (s: string) => s.replace(/^\s+|\s+$/gu, '');

/** Một chương -> {cụm: {loại: số lần}} (vbook_lac.tag_chapter). `body` = nguyên văn đã xoá rác. */
export function tagChapter(m: LacModel, body: string[], maxLen = STORE_MAX_LEN): ChapterEnts {
  const ls = body.map(pyStrip).filter(Boolean);
  if (!ls.length) return {};
  const found: ChapterEnts = {};
  for (const [w0, kind] of m.tagText(ls.join('\n'))) {
    const w = pyStrip(w0);
    if (!w || [...w].length > maxLen || !HAN_RE.test(w)) continue;
    if (m.titles.has(w)) continue;
    const d = (found[w] ||= {});
    d[kind] = (d[kind] || 0) + 1;
  }
  return found;
}
