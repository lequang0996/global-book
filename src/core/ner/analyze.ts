/**
 * Phân tích tên riêng (Nhân danh / Địa danh / Tổ chức) của một truyện bằng LAC chạy trên máy.
 * Kết quả từng chương được nhớ (kv ner:<truyện>:<chương>) để lần sau không phải chạy lại.
 * Tên được duyệt sẽ lưu vào TỪ ĐIỂN RIÊNG của truyện (chỉ trên máy người dùng):
 *   chữ Hán = Hán Việt (đọc tiếng Việt) + Pinyin không dấu (đọc ngôn ngữ khác).
 */
import { blobGet, getText, kvGet, kvSet, listChapters, listNames, putNames, type Story } from '../db';
import { dictStore, firstMeaning, splitEntry } from '../qt/dict';
import { hanVietName, pinyinName } from './names';
import { settings } from '../settings';
import { parseRange } from '../text';
import LacWorker from '../../workers/lac.worker?worker';

export interface NameCandidate {
  han: string;
  vi: string;
  pinyin: string;
  type: 'PER' | 'LOC' | 'ORG';
  count: number;
  complete: boolean;
  exists: boolean;
  checked: boolean;
}

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (!worker) {
    worker = new LacWorker();
    worker.onmessage = (e) => {
      const { id, ok, res, error } = e.data;
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      ok ? p.resolve(res) : p.reject(new Error(error));
    };
  }
  return worker;
}

function tag(lines: string[]): Promise<Record<string, Record<string, number>>> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, lines, maxLen: 8 });
  });
}

export function disposeLac() {
  worker?.terminate();
  worker = null;
}

async function readings(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const lac = await blobGet('lac:phienam');
  if (lac && typeof lac.data === 'string') {
    for (const line of lac.data.split(/\r?\n/)) {
      const kv = splitEntry(line);
      if (kv) out.set(kv[0], firstMeaning(kv[1]));
    }
  }
  for (const [k, v] of await dictStore.phienAm()) if (!out.has(k)) out.set(k, firstMeaning(v));
  return out;
}

export interface AnalyzeOpts {
  range: string; // '' = mọi chương có nguyên văn, '1-50', '1-20,30'
  onProgress?: (done: number, total: number) => void;
  cancel?: { cancelled: boolean };
}

/**
 * Tự động phân tích tên của các chương idxs (chỉ số 0-based) và lưu tên đủ tin cậy (đủ âm Hán Việt, chưa có)
 * vào từ điển riêng của truyện. Kết quả từng chương được nhớ nên gọi lại rất nhanh. Trả về số tên mới.
 */
const autoRunning = new Set<string>();
/** Hậu tố xưng hô hợp lệ sau tên (陸哥, 楊叔...) */
const TITLE_SUFFIX = new Set([...'哥姐叔伯兄弟妹姨爺爷婆嫂娘公氏郎君']);

export async function autoNames(story: Story, idxs: number[]): Promise<number> {
  if (story.lang !== 'zh' || !idxs.length) return 0;
  if (!(await blobGet('lac:weights'))) return 0;
  const chs = await listChapters(story.id);
  const pos = idxs.map((i) => chs.findIndex((c) => c.idx === i)).filter((p) => p >= 0);
  if (!pos.length) return 0;
  const lock = `${story.id}:${pos.join(',')}`;
  if (autoRunning.has(lock)) return 0;
  autoRunning.add(lock);
  try {
    const range = pos.map((p) => String(p + 1)).join(',');
    const cands = await analyzeStory(story, { range });
    const pick = cands.filter((c) => c.checked);
    if (pick.length) {
      await putNames(pick.map((c) => ({ storyId: story.id, han: c.han, vi: c.vi, pinyin: c.pinyin, type: c.type, count: c.count })));
    }
    return pick.length;
  } catch {
    return 0;
  } finally {
    autoRunning.delete(lock);
  }
}

export async function analyzeStory(story: Story, opts: AnalyzeOpts): Promise<NameCandidate[]> {
  const chs = await listChapters(story.id);
  const idxs = parseRange(opts.range, chs.length);
  const totals = new Map<string, Record<string, number>>();
  const firstType = new Map<string, string>();
  let done = 0;
  for (const i of idxs) {
    if (opts.cancel?.cancelled) break;
    const ch = chs[i];
    if (!ch) continue;
    const key = `ner:${story.id}:${ch.idx}`;
    let res = await kvGet<Record<string, Record<string, number>> | null>(key, null);
    if (!res) {
      const src = await getText(story.id, ch.idx, 'src');
      if (src && src.length) {
        res = await tag(src);
        await kvSet(key, res);
      }
    }
    if (res) {
      for (const [w, kinds] of Object.entries(res)) {
        const t = totals.get(w) || {};
        for (const [k, n] of Object.entries(kinds)) t[k] = (t[k] || 0) + n;
        totals.set(w, t);
        if (!firstType.has(w)) firstType.set(w, Object.keys(kinds)[0]);
      }
    }
    done++;
    opts.onProgress?.(done, idxs.length);
  }
  const s = settings.value;
  const minL = Math.max(1, Math.min(s.nerMinLen, s.nerMaxLen)), maxL = Math.max(s.nerMinLen, s.nerMaxLen);
  const existing = new Set((await listNames(story.id)).map((n) => n.han));
  const rd = await readings();
  const out: NameCandidate[] = [];
  for (const [han, kinds] of totals) {
    const len = [...han].length;
    if (len < minL || len > maxL) continue;
    const count = Object.values(kinds).reduce((a, b) => a + b, 0);
    if (count < s.nerMinFreq) continue;
    const type = (Object.entries(kinds).sort((a, b) => b[1] - a[1])[0][0] || 'PER') as NameCandidate['type'];
    const person = (firstType.get(han) || type) === 'PER';
    const { vi, complete } = hanVietName(han, rd, person);
    const exists = existing.has(han);
    out.push({ han, vi, pinyin: pinyinName(han, person), type, count, complete, exists, checked: !exists && complete });
  }
  // "Tên + động từ" do LAC dính chữ (vd 秦銘笑 = 秦銘 + 笑): bỏ chọn khi tên gốc xuất hiện nhiều hơn hẳn
  const counts = new Map(out.map((c) => [c.han, c.count]));
  for (const c of out) {
    if (!c.checked) continue;
    const chars = [...c.han];
    for (let cut = 1; cut <= 2 && chars.length - cut >= 2; cut++) {
      const base = chars.slice(0, -cut).join('');
      const tail = chars.slice(-cut).join('');
      if (cut === 1 && TITLE_SUFFIX.has(tail)) continue;
      const baseN = counts.get(base) ?? (existing.has(base) ? Infinity : 0);
      if (baseN >= c.count * 5) {
        c.checked = false;
        break;
      }
    }
  }
  return out.sort((a, b) => b.count - a.count);
}
