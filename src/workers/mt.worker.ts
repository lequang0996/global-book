/// <reference lib="webworker" />
/**
 * Worker chạy HachimiMT (Marian zh→vi, ONNX int8) bằng onnxruntime-web (WebAssembly, 1 luồng).
 * Model lấy từ IndexedDB (mt:enc, mt:dec, mt:tok, đã mã hoá bằng vault). Giải mã tham lam (greedy, như bản thử CTranslate2 beam 1)
 * theo lô: các câu dài gần nhau chạy chung một lượt để tận dụng phép nhân ma trận.
 */
import * as ort from 'onnxruntime-web/wasm';
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import { blobGet, blobSet } from '../core/db';
import { unsealBin, unsealText } from '../core/vault';
import { MarianTokenizer, type TokJson } from '../core/mt/tokenizer';

type Msg = { type: 'translate'; id: number; segs: string[]; batch?: number } | { type: 'warm'; id: number };

// File .wasm (~15 MB) KHÔNG đóng trong app: tải cùng model (ort.wasm trong hachimi.zip của gói GitHub, lưu mt:wasm);
// gói cũ chưa có thì tải một lần từ jsDelivr (npm onnxruntime-web, đúng phiên bản) rồi lưu. Bản web dev dùng file trong node_modules.
ort.env.wasm.wasmPaths = { mjs: mjsUrl };
const ORT_VER = '1.31.1';
const ORT_CDN = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VER}/dist/ort-wasm-simd-threaded.wasm`;
async function wasmBinary(): Promise<Uint8Array> {
  const have = await blobGet('mt:wasm');
  if (have) return new Uint8Array(have.data as ArrayBuffer);
  const url = import.meta.env.DEV ? (await import('onnxruntime-web/ort-wasm-simd-threaded.wasm?url')).default : ORT_CDN;
  const r = await fetch(url);
  if (!r.ok) throw new Error('MT_WASM ' + r.status);
  const buf = await r.arrayBuffer();
  if (!import.meta.env.DEV) await blobSet('mt:wasm', buf);
  return new Uint8Array(buf);
}
ort.env.wasm.numThreads = 1; // WebView không bật crossOriginIsolated: không có luồng
ort.env.logLevel = 'error';

let ready: Promise<{ enc: ort.InferenceSession; dec: ort.InferenceSession; tok: MarianTokenizer }> | null = null;

async function load() {
  const [e, d, t] = await Promise.all([blobGet('mt:enc'), blobGet('mt:dec'), blobGet('mt:tok')]);
  if (!e || !d || !t) throw new Error('MT_MISSING');
  const tok = new MarianTokenizer(JSON.parse(await unsealText(t.data)) as TokJson);
  ort.env.wasm.wasmBinary ??= await wasmBinary();
  const opt: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const enc = await ort.InferenceSession.create(new Uint8Array((await unsealBin(e.data))!), opt);
  const dec = await ort.InferenceSession.create(new Uint8Array((await unsealBin(d.data))!), opt);
  return { enc, dec, tok };
}

const MAX_OUT = 256;
let BATCH = 8;

async function translateBatch(m: Awaited<ReturnType<typeof load>>, segs: string[]): Promise<string[]> {
  const { enc, dec, tok } = m;
  const J = tok.j;
  const ids = segs.map((s) => tok.encode(s));
  const B = ids.length;
  const S = Math.max(...ids.map((x) => x.length));
  const inp = new BigInt64Array(B * S).fill(BigInt(J.pad));
  const mask = new BigInt64Array(B * S);
  ids.forEach((row, b) => row.forEach((v, i) => ((inp[b * S + i] = BigInt(v)), (mask[b * S + i] = 1n))));
  const maskT = new ort.Tensor('int64', mask, [B, S]);
  const encOut = await enc.run({ input_ids: new ort.Tensor('int64', inp, [B, S]), attention_mask: maskT });
  const hidden = encOut[enc.outputNames[0]];

  const past: Record<string, ort.Tensor> = {};
  const zeros = (len: number) => new ort.Tensor('float32', new Float32Array(0), [B, J.heads, len, J.dim]);
  for (let l = 0; l < J.layers; l++) {
    for (const k of ['decoder', 'encoder'] as const) {
      const z = k === 'decoder' ? zeros(0) : new ort.Tensor('float32', new Float32Array(B * J.heads * S * J.dim), [B, J.heads, S, J.dim]);
      past[`past_key_values.${l}.${k}.key`] = z;
      past[`past_key_values.${l}.${k}.value`] = z;
    }
  }
  const out: number[][] = Array.from({ length: B }, () => []);
  const done = new Array<boolean>(B).fill(false);
  let cur = new BigInt64Array(B); // decoder_start = pad (0)
  let first = true;
  for (let step = 0; step < MAX_OUT; step++) {
    const feed: Record<string, ort.Tensor> = {
      encoder_attention_mask: maskT,
      input_ids: new ort.Tensor('int64', cur, [B, 1]),
      encoder_hidden_states: hidden,
      use_cache_branch: new ort.Tensor('bool', new Uint8Array([first ? 0 : 1]), [1]),
      ...past,
    };
    const r = await dec.run(feed);
    const logits = r[dec.outputNames[0]];
    const V = logits.dims[2];
    const T = logits.dims[1];
    const data = logits.data as Float32Array;
    const next = new BigInt64Array(B);
    for (let b = 0; b < B; b++) {
      if (done[b]) {
        next[b] = BigInt(J.pad);
        continue;
      }
      const base = (b * T + (T - 1)) * V;
      let best = -Infinity;
      let arg = J.eos;
      for (let v = 0; v < V; v++) {
        if (v === J.pad) continue; // pad không bao giờ là chữ ra
        const x = data[base + v];
        if (x > best) {
          best = x;
          arg = v;
        }
      }
      if (arg === J.eos) done[b] = true;
      else out[b].push(arg);
      next[b] = BigInt(arg);
    }
    for (const n of dec.outputNames.slice(1)) {
      if (first || n.includes('.decoder.')) past[n.replace('present', 'past_key_values')] = r[n];
    }
    first = false;
    cur = next;
    if (done.every(Boolean)) break;
  }
  return out.map((o) => tok.decode(o));
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const msg = e.data;
  try {
    ready ??= load();
    const m = await ready;
    if (msg.type === 'warm') return postMessage({ type: 'done', id: msg.id, out: [] });
    // câu dài gần nhau chạy chung lô (ít phần đệm), trả về đúng thứ tự
    if (msg.batch) BATCH = msg.batch;
    const order = msg.segs.map((_, i) => i).sort((a, b) => msg.segs[a].length - msg.segs[b].length);
    const res: string[] = new Array(msg.segs.length);
    let n = 0;
    for (let i = 0; i < order.length; i += BATCH) {
      const idx = order.slice(i, i + BATCH);
      const outs = await translateBatch(m, idx.map((k) => msg.segs[k]));
      idx.forEach((k, j) => (res[k] = outs[j]));
      n += idx.length;
      postMessage({ type: 'progress', id: msg.id, p: n / msg.segs.length });
    }
    postMessage({ type: 'done', id: msg.id, out: res });
  } catch (err) {
    ready = null;
    postMessage({ type: 'error', id: msg.id, message: (err as Error).message || String(err) });
  }
};
