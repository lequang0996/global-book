/**
 * Biên tập tiếng Việt trên máy bằng HachimiMT (Marian zh→vi): nguyên văn (giản thể) -> câu tiếng Việt.
 * Tên riêng của truyện được thay bằng tên giữ chỗ (张三 -> "Trương Tam"…) trước khi dịch rồi đổi lại thành Hán Việt trong từ điển
 * riêng; model dịch mất tên giữ chỗ thì dịch lại câu đó, để nguyên chữ Hán của tên bị mất.
 */
import MtWorker from '../../workers/mt.worker?worker';
import { toSimplified } from '../qt/engine';
import type { StoryName } from '../db';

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

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: string[]) => void; reject: (e: Error) => void; progress?: (p: number) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new MtWorker();
  worker.onmessage = (e: MessageEvent) => {
    const d = e.data;
    const p = pending.get(d.id);
    if (!p) return;
    if (d.type === 'progress') p.progress?.(d.p);
    else {
      pending.delete(d.id);
      if (d.type === 'done') p.resolve(d.out);
      else p.reject(new Error(d.message));
    }
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error(e.message || 'MT_WORKER'));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

function call(segs: string[], progress?: (p: number) => void): Promise<string[]> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, progress });
    getWorker().postMessage({ type: 'translate', id, segs });
  });
}

/** Nạp model sẵn (lần đầu mất vài giây). */
export function warmMt(): Promise<unknown> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ type: 'warm', id });
  });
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

function maskSeg(seg: string, names: Map<string, string>, maxl: number, skip?: Set<string>): Masked {
  const pool = POOL.filter(([h]) => !seg.includes(h));
  const used = new Map<string, [string, string]>();
  let out = '';
  let i = 0;
  while (i < seg.length) {
    let hit = '';
    for (let L = Math.min(maxl, seg.length - i); L >= 2; L--) {
      const w = seg.slice(i, i + L);
      if (names.has(w)) {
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
  const masked = segs.map((s) => maskSeg(s, names, maxl));
  const raw = await call(
    masked.map((m) => m.text),
    progress,
  );
  // tên giữ chỗ bị dịch mất ("Lý Tứ" -> "bốn người họ Lý"): dịch lại, để nguyên chữ Hán cho tên bị mất
  const retry: number[] = [];
  masked.forEach((m, k) => {
    const lost = [...m.used].filter(([, [, ph]]) => !raw[k].toLowerCase().includes(ph.toLowerCase())).map(([w]) => w);
    if (!lost.length) return;
    masked[k] = maskSeg(segs[k], names, maxl, new Set(lost));
    retry.push(k);
  });
  if (retry.length) {
    const again = await call(retry.map((k) => masked[k].text));
    retry.forEach((k, j) => (raw[k] = again[j]));
  }
  const out: string[][] = lines.map(() => []);
  raw.forEach((o, k) => out[owner[k]].push(restore(o, masked[k], names)));
  return out.map((p) => p.join(' '));
}
