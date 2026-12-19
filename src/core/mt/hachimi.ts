/**
 * Biên tập tiếng Việt trên máy bằng HachimiMT (Marian zh→vi): nguyên văn (giản thể) -> câu tiếng Việt.
 * Tên riêng của truyện được thay bằng tên giữ chỗ (张三 -> "Trương Tam"…) trước khi dịch rồi đổi lại thành Hán Việt trong từ điển
 * riêng; model dịch mất tên giữ chỗ thì dịch lại câu đó, để nguyên chữ Hán của tên bị mất.
 */
import MtWorker from '../../workers/mt.worker?worker';
import { registerPlugin } from '@capacitor/core';
import { toSimplified } from '../qt/engine';
import { dictStore } from '../qt/dict';
import { idioms, insideIdiom, plainIdioms } from '../idioms';
import { isNative } from '../platform';
import { blobGet, db, kvSet, type StoryName } from '../db';
import { unsealBin, unsealText } from '../vault';
import { MarianTokenizer, type TokJson } from './tokenizer';

const POOL: [string, string][] = [
  ['张三', 'Trương Tam'],
  ['李四', 'Lý Tứ'],
  ['王五', 'Vương Ngũ'],
  ['赵六', 'Triệu Lục'],
  ['孙七', 'Tôn Thất'],
  ['周八', 'Chu Bát'],
  ['吴九', 'Ngô Cửu'],
  ['郑十', 'Trịnh Thập'],
  ['钱一', 'Tiền Nhất'],
  ['冯二', 'Phùng Nhị'],
];
/** câu dài hơn thì chia theo dấu kết câu (model học trên câu ngắn) */
const MAX_SEG = 120;

/**
 * Số luồng HachimiMT chạy cùng lúc (mỗi luồng một worker, chiếm một nhân CPU và ~300 MB RAM).
 * Điện thoại (app Android) luôn 1 truyện một lúc (đỡ nóng máy, hao pin, bị Android đóng app).
 * Bản web trên máy tính theo cấu hình: RAM ≥ 8 GB và ≥ 8 nhân -> 3; RAM ≥ 6 GB và ≥ 6 nhân -> 2; còn lại 1 (Chrome báo RAM tối đa 8).
 */
export function mtParallel(): number {
  if (isNative) return 1;
  const mem = (navigator as any).deviceMemory as number | undefined;
  const cores = navigator.hardwareConcurrency || 4;
  if (!mem) return cores >= 8 ? 2 : 1;
  if (mem >= 8 && cores >= 8) return 3;
  if (mem >= 6 && cores >= 6) return 2;
  return 1;
}

interface Slot {
  w: Worker;
  busy: number;
}
const slots: Slot[] = [];
let seq = 0;
const pending = new Map<number, { slot: Slot; resolve: (v: string[]) => void; reject: (e: Error) => void; progress?: (p: number) => void }>();

function newSlot(): Slot {
  const slot: Slot = { w: new MtWorker(), busy: 0 };
  slot.w.onmessage = (e: MessageEvent) => {
    const d = e.data;
    const p = pending.get(d.id);
    if (!p) return;
    if (d.type === 'progress') p.progress?.(d.p);
    else {
      pending.delete(d.id);
      slot.busy--;
      if (d.type === 'done') p.resolve(d.out);
      else p.reject(new Error(d.message));
    }
  };
  slot.w.onerror = (e) => {
    for (const [id, p] of pending) if (p.slot === slot) (p.reject(new Error(e.message || 'MT_WORKER')), pending.delete(id));
    slot.w.terminate();
    slots.splice(slots.indexOf(slot), 1);
  };
  slots.push(slot);
  return slot;
}

/** Worker rảnh nhất; đang bận hết mà chưa đủ số luồng của máy thì mở thêm. */
function pick(): Slot {
  const free = [...slots].sort((x, y) => x.busy - y.busy)[0];
  if (free && (free.busy === 0 || slots.length >= mtParallel())) return free;
  return newSlot();
}

function send(type: 'translate' | 'warm', segs: string[], progress?: (p: number) => void): Promise<string[]> {
  const id = ++seq;
  const slot = pick();
  slot.busy++;
  return new Promise((resolve, reject) => {
    pending.set(id, { slot, resolve, reject, progress });
    slot.w.postMessage({ type, id, segs });
  });
}

// ---------------------------------------------------------------- Android: ONNX Runtime gốc (`HachimiPlugin.java`, `MtCore.java`)
/**
 * Trên Android HachimiMT CHỈ chạy bằng ONNX Runtime gốc (không còn WASM trong WebView): cùng model, cùng cách giải mã (kết quả
 * giống hệt), đo trên Redmi ~8 giây/chương thay vì ~50 giây. Model chỉ có MỘT bản: file trong `files/mt` của app (chủ app chọn);
 * IndexedDB chỉ giữ `mt:tok` (bộ tách từ, chạy ở JS). Bản cũ còn mt:enc/mt:dec trong IndexedDB thì chép sang một lần rồi xoá.
 */
interface HachimiNative {
  status(): Promise<{ ver: string; threads: number }>;
  put(o: { name: string; b64: string; append: boolean }): Promise<void>;
  commit(o: { ver: string }): Promise<void>;
  translate(o: { ids: number[][]; pad: number; eos: number; heads: number; dim: number; layers: number; batch: number; maxOut: number; id: number }): Promise<{ out: number[][] }>;
  release(): Promise<void>;
  addListener(ev: 'progress', fn: (d: { id: number; p: number }) => void): Promise<{ remove: () => Promise<void> }>;
}
const Hachimi = registerPlugin<HachimiNative>('Hachimi');
let nativeTok: Promise<MarianTokenizer> | null = null;

/** Dấu phiên bản model của code Android ('' = chưa có). */
export async function nativeModelVer(): Promise<string> {
  if (!isNative) return '';
  try {
    return (await Hachimi.status()).ver || '';
  } catch {
    return '';
  }
}

/** Chép model (encoder/decoder.onnx đã giải nén) sang code Android, từng phần base64. */
export async function putNativeModel(files: { enc: Uint8Array; dec: Uint8Array }, ver: string, onP?: (p: number) => void) {
  const CH = 768 * 1024;
  const total = files.enc.length + files.dec.length;
  let sent = 0;
  for (const [name, u] of [['encoder.onnx', files.enc], ['decoder.onnx', files.dec]] as const) {
    for (let i = 0; i < u.length; i += CH) {
      const part = u.subarray(i, i + CH);
      await Hachimi.put({ name, b64: toB64(part), append: i > 0 });
      sent += part.length;
      onP?.(sent / total);
    }
  }
  await Hachimi.commit({ ver });
  nativeTok = null;
}

/** Bản cũ: model còn trong IndexedDB -> xoá (đã có bản file của code Android). */
async function dropIdbModel() {
  const d = await db();
  for (const k of ['mt:enc', 'mt:dec', 'mt:wasm']) await d.delete('blobs', k).catch(() => {});
}

function toB64(u: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

async function nativeLoad(): Promise<MarianTokenizer> {
  const t = await blobGet('mt:tok');
  if (!t) throw new Error('MT_MISSING');
  if (!(await nativeModelVer())) {
    // bản cũ: model trong IndexedDB -> chép sang code Android một lần
    const [e, d] = await Promise.all([blobGet('mt:enc'), blobGet('mt:dec')]);
    const eb = e && (await unsealBin(e.data));
    const db2 = d && (await unsealBin(d.data));
    if (!eb || !db2) {
      await kvSet('res:mt', ''); // lần đồng bộ tài nguyên kế tải lại hachimi.zip
      throw new Error('MT_MISSING');
    }
    await putNativeModel({ enc: new Uint8Array(eb), dec: new Uint8Array(db2) }, `v1:${e!.at}:${d!.at}`);
  }
  await dropIdbModel(); // chỉ giữ một bản (file của code Android)
  return new MarianTokenizer(JSON.parse(await unsealText(t.data)) as TokJson);
}

async function nativeCall(segs: string[], progress?: (p: number) => void): Promise<string[]> {
  const tok = await (nativeTok ??= nativeLoad().catch((err) => {
    nativeTok = null;
    throw err;
  }));
  const id = ++seq;
  const sub = progress ? await Hachimi.addListener('progress', (d) => d.id === id && progress(d.p)) : null;
  try {
    const J = tok.j;
    const r = await Hachimi.translate({ ids: segs.map((s) => tok.encode(s)), pad: J.pad, eos: J.eos, heads: J.heads, dim: J.dim, layers: J.layers, batch: 8, maxOut: 256, id });
    return r.out.map((o) => tok.decode(o));
  } finally {
    void sub?.remove();
  }
}

async function call(segs: string[], progress?: (p: number) => void): Promise<string[]> {
  if (!segs.length) return [];
  if (isNative) return nativeCall(segs, progress); // Android: chỉ ONNX Runtime gốc
  return send('translate', segs, progress);
}

/** Nạp model sẵn (lần đầu mất vài giây). */
export function warmMt(): Promise<unknown> {
  if (isNative) return (nativeTok ??= nativeLoad().catch((err) => ((nativeTok = null), Promise.reject(err))));
  return send('warm', []);
}

function splitLong(line: string): string[] {
  if (line.length <= MAX_SEG) return [line];
  const out: string[] = [];
  let cur = '';
  for (const p of line.split(/(?<=[。！？!?；…])/)) {
    if (cur && cur.length + p.length > MAX_SEG) {
      out.push(cur);
      cur = p;
    } else cur += p;
  }
  if (cur) out.push(cur);
  return out;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Masked {
  text: string;
  used: Map<string, [string, string]>; // tên (giản thể) -> [chữ giữ chỗ, đọc]
}

function maskSeg(seg: string, names: Map<string, string>, maxl: number, skip?: Set<string>, idiomSpans: [number, number][] = []): Masked {
  const pool = POOL.filter(([h]) => !seg.includes(h));
  const used = new Map<string, [string, string]>();
  let out = '';
  let i = 0;
  while (i < seg.length) {
    let hit = '';
    for (let L = Math.min(maxl, seg.length - i); L >= 2; L--) {
      const w = seg.slice(i, i + L);
      // tên nằm trọn trong thành ngữ (見獵心喜 ≠ tên 獵心喜): để AI dịch cả thành ngữ
      if (names.has(w) && !insideIdiom(idiomSpans, i, i + L)) {
        hit = w;
        break;
      }
    }
    if (!hit) {
      out += seg[i++];
      continue;
    }
    if (!used.has(hit) && !skip?.has(hit) && used.size < pool.length) used.set(hit, pool[used.size]);
    out += used.get(hit)?.[0] ?? hit;
    i += hit.length;
  }
  return { text: out, used };
}

function restore(o: string, m: Masked, names: Map<string, string>): string {
  for (const [w, [, ph]] of m.used) o = o.replace(new RegExp(esc(ph), 'gi'), names.get(w)!);
  return o.replace(/([“"「‘(（])\s+/g, '$1').replace(/\s+([”"」’)）,.!?:;…])/g, '$1');
}

/**
 * Dịch các dòng nguyên văn (tiếng Trung) sang tiếng Việt. Trả về đúng số dòng.
 * storyNames: từ điển tên riêng của truyện (khoá chữ Hán gốc).
 */
export async function hachimiLines(lines: string[], storyNames: Map<string, StoryName>, progress?: (p: number) => void): Promise<string[]> {
  const names = new Map<string, string>();
  for (const n of storyNames.values()) {
    const k = toSimplified(n.han);
    if ([...k].length >= 2 && n.vi.trim()) names.set(k, n.vi.trim());
  }
  const maxl = Math.max(2, ...[...names.keys()].map((k) => k.length));
  const segs: string[] = [];
  const owner: number[] = [];
  lines.forEach((l, li) => {
    for (const s of splitLong(toSimplified(l).trim())) {
      if (!s) continue;
      segs.push(s);
      owner.push(li);
    }
  });
  const id = await idioms().catch(() => null);
  const spans = segs.map((s) => (id ? id.spans(s) : []));
  const masked = segs.map((s, k) => maskSeg(s, names, maxl, undefined, spans[k]));
  const raw = await call(
    masked.map((m) => m.text),
    progress,
  );
  // tên giữ chỗ bị dịch mất ("Lý Tứ" -> "bốn người họ Lý"): dịch lại, để nguyên chữ Hán cho tên bị mất
  const retry: number[] = [];
  masked.forEach((m, k) => {
    const lost = [...m.used].filter(([, [, ph]]) => !raw[k].toLowerCase().includes(ph.toLowerCase())).map(([w]) => w);
    if (!lost.length) return;
    masked[k] = maskSeg(segs[k], names, maxl, new Set(lost), spans[k]);
    retry.push(k);
  });
  if (retry.length) {
    const again = await call(retry.map((k) => masked[k].text));
    retry.forEach((k, j) => (raw[k] = again[j]));
  }
  // thành ngữ AI để nguyên âm Hán Việt -> nghĩa thuần Việt (từ điển thành ngữ)
  const pa = id ? await dictStore.phienAm().catch(() => null) : null;
  const out: string[][] = lines.map(() => []);
  raw.forEach((o, k) => {
    let v = restore(o, masked[k], names);
    if (id && pa && spans[k].length) v = plainIdioms(v, segs[k], id, (c) => pa.get(c));
    out[owner[k]].push(v);
  });
  return out.map((p) => p.join(' '));
}
