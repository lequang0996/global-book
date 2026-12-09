/// <reference lib="webworker" />
/**
 * Giọng đọc Piper chạy hoàn toàn trên máy:
 *   văn bản --espeak-ng (piper_phonemize.wasm)--> mã âm vị --model VITS .onnx (onnxruntime-web)--> âm thanh PCM.
 * File giọng (.onnx + .onnx.json) lấy từ IndexedDB (tải từ thư mục Voices trên Drive).
 * Tin nhắn: {type:'synth', id, voice, text, speed} -> {id, ok, audio: Float32Array, rate}.
 */
import * as ort from 'onnxruntime-web/wasm';
// @ts-ignore: module Emscripten (CommonJS), không có kiểu
import createPiperPhonemize from '@diffusionstudio/piper-wasm/build/piper_phonemize.js';
import { db } from '../core/db';
import { unsealBin, unsealText } from '../core/vault';

const BASE = new URL('/piper/', self.location.origin).href; // app (https://localhost/) và dev đều phục vụ /piper/ ở gốc
ort.env.wasm.numThreads = 1; // WebView không có SharedArrayBuffer (không cross-origin isolated)

interface VoiceCfg {
  audio?: { sample_rate?: number };
  espeak?: { voice?: string };
  inference?: { noise_scale?: number; length_scale?: number; noise_w?: number };
  num_speakers?: number;
  phoneme_id_map?: Record<string, number[]>;
}

let phon: any = null;
let printed: ((s: string) => void) | null = null;
async function phonemizer() {
  if (phon) return phon;
  phon = await createPiperPhonemize({
    print: (s: string) => printed?.(s),
    printErr: () => {},
    locateFile: (u: string) => BASE + u.split('/').pop(),
  });
  return phon;
}

/** Văn bản -> mã âm vị theo bảng phoneme_id_map của giọng (giống piper: ^ _ p1 _ p2 _ … $). */
async function phonemeIds(text: string, cfg: VoiceCfg): Promise<number[]> {
  const m = await phonemizer();
  const out: { phonemes?: string[]; phoneme_ids?: number[] } = await new Promise((res, rej) => {
    printed = (s) => {
      try {
        res(JSON.parse(s));
      } catch (e) {
        rej(e);
      }
    };
    m.callMain(['-l', cfg.espeak?.voice || 'vi', '--input', JSON.stringify([{ text }]), '--espeak_data', '/espeak-ng-data']);
  });
  printed = null;
  const map = cfg.phoneme_id_map;
  if (map && out.phonemes?.length) {
    const id = (p: string) => map[p]?.[0];
    const pad = id('_') ?? 0;
    const ids: number[] = [id('^') ?? 1, pad];
    for (const p of out.phonemes) {
      const v = id(p);
      if (v === undefined) continue;
      ids.push(v, pad);
    }
    ids.push(id('$') ?? 2);
    return ids;
  }
  return out.phoneme_ids || [];
}

const sessions = new Map<string, { s: ort.InferenceSession; cfg: VoiceCfg }>();
async function voice(name: string) {
  const hit = sessions.get(name);
  if (hit) return hit;
  const d = await db();
  const model = await d.get('blobs', `voice:${name}:onnx`);
  const json = await d.get('blobs', `voice:${name}:json`);
  const bin = model ? await unsealBin(model.data) : null;
  if (!bin || !json) throw new Error('VOICE_MISSING');
  const cfg = JSON.parse(await unsealText(json.data)) as VoiceCfg;
  const s = await ort.InferenceSession.create(new Uint8Array(bin), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  // chỉ giữ một giọng trong bộ nhớ (model lớn)
  for (const [k, v] of sessions) if (k !== name) (void v.s.release(), sessions.delete(k));
  const v = { s, cfg };
  sessions.set(name, v);
  return v;
}

async function synth(name: string, text: string, speed: number) {
  const { s, cfg } = await voice(name);
  const ids = await phonemeIds(text, cfg);
  if (ids.length < 3) return { audio: new Float32Array(0), rate: cfg.audio?.sample_rate || 22050 };
  const inf = cfg.inference || {};
  const feeds: Record<string, ort.Tensor> = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map((x) => BigInt(x))), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([inf.noise_scale ?? 0.667, (inf.length_scale ?? 1) / Math.max(0.3, speed), inf.noise_w ?? 0.8]), [3]),
  };
  if ((cfg.num_speakers || 1) > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  const r = await s.run(feeds);
  const out = r[s.outputNames[0]];
  return { audio: new Float32Array(out.data as Float32Array), rate: cfg.audio?.sample_rate || 22050 };
}

self.onmessage = async (e: MessageEvent<{ type: 'synth'; id: number; voice: string; text: string; speed: number }>) => {
  const { id, voice: name, text, speed } = e.data;
  try {
    const { audio, rate } = await synth(name, text, speed);
    postMessage({ id, ok: true, audio, rate }, [audio.buffer]);
  } catch (err) {
    postMessage({ id, ok: false, error: (err as Error).message || String(err) });
  }
};
