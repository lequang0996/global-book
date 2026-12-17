/**
 * Phân tích tên riêng (Nhân danh / Địa danh / Tổ chức) bằng LAC chạy trên máy — làm ĐÚNG như công cụ tham chiếu
 * (Quick Translate Me: pipeline.analyze_names + analyzer.build_candidates + namehv):
 *  1. Mỗi chương: nguyên văn đã xoá rác -> LAC (lacCore.tagChapter) -> {cụm: {loại: số lần}}; nhớ theo chữ ký nội dung.
 *  2. Cộng dồn theo thứ tự chương; "loại đầu tiên" = loại gặp đầu tiên ở chương xuất hiện đầu tiên.
 *  3. Lọc độ dài (số chữ), tổng số lần của các loại đang chọn ≥ tần suất tối thiểu.
 *  4. Hán Việt: âm đầu tiên trong PhienAm của từ điển QT (names.ts), viết hoa từng âm tiết, hậu tố viết thường.
 *  5. Đánh dấu đã có trong từ điển riêng của truyện / Names chung; tick sẵn tên chưa có trong từ điển riêng và đủ phiên âm.
 *  6. Sắp theo mã Unicode của chữ Hán; xuất file `Hán=Hán Việt` giống hệt file Name_<truyện>_<ngày giờ>.txt.
 */
import { blobGet, db, getText, kvGet, kvSet, listChapters, listNames, putNames, type Chapter, type Story } from '../db';
import { dictStore, firstMeaning } from '../qt/dict';
import { engine, toSimplified } from '../qt/engine';
import { appConfig } from '../config';
import { JunkCleaner } from '../postprocess';
import { ensureSource, sourceIfAvailable } from '../library';
import { hanVietName, pinyinName } from './names';
import type { ChapterEnts } from './lacCore';
import { settings } from '../settings';
import { markSplitNames, markCommonWords, countBySimplified } from './splitGuard';
import LacWorker from '../../workers/lac.worker?worker';

export type NerType = 'PER' | 'LOC' | 'ORG';
export const NER_TYPES: NerType[] = ['PER', 'LOC', 'ORG'];

export interface NameCandidate {
  han: string; // nguyên văn trong truyện (khoá file xuất)
  dictKey: string; // giản thể (khoá từ điển)
  vi: string;
  pinyin: string;
  type: NerType; // loại chiếm nhiều nhất
  count: number;
  complete: boolean; // đủ phiên âm
  exists: string | null; // nghĩa đã có trong TỪ ĐIỂN RIÊNG của truyện
  inNames: string | null; // nghĩa đã có trong Names (từ điển QT chung) — chỉ để tham khảo
  current: string; // convert hiện tại
  sample: string; // ngữ cảnh ở chương xuất hiện đầu tiên
  chapter: number; // vị trí chương xuất hiện đầu tiên (0-based)
  checked: boolean;
  split?: string; // có vẻ là tên này dính thêm chữ của từ bên cạnh (không tick sẵn, `splitGuard.ts`)
  common?: string; // trùng từ thông dụng của VietPhrase (không tick sẵn, `markCommonWords`)
}

export interface NamesResult {
  candidates: NameCandidate[];
  chapters: number; // số chương trong phạm vi
  analyzed: number; // số chương chạy LAC
  cached: number; // số chương lấy từ bộ nhớ đệm
  skipped: number; // chương không có nguyên văn
  first: number;
  last: number;
}

export interface AnalyzeOpts {
  /** vị trí chương (0-based); bỏ trống = cả truyện */
  positions?: number[];
  onProgress?: (p: { phase: 'lac' | 'build'; done: number; total: number }) => void;
  cancel?: { cancelled: boolean };
  /** tải nguyên văn còn thiếu (truyện nhập bằng link) — mặc định có */
  fetchMissing?: boolean;
}

// ---------------------------------------------------------------- nhóm worker LAC
interface Slot {
  w: Worker;
  busy: boolean;
}
let pool: Slot[] = [];
let seq = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
const pending = new Map<number, { resolve: (v: ChapterEnts) => void; reject: (e: Error) => void; slot: Slot }>();
const waiters: (() => void)[] = [];

/** Số worker LAC: theo số nhân CPU và RAM (~80 MB/worker), tối đa 8. */
function poolSize(): number {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }) : undefined;
  const hc = nav?.hardwareConcurrency || 2;
  const ramCap = nav?.deviceMemory ? Math.max(1, Math.floor(nav.deviceMemory)) : 4;
  return Math.max(1, Math.min(8, hc - 1, ramCap));
}

function ensurePool() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  while (pool.length < poolSize()) {
    const slot: Slot = { w: new LacWorker(), busy: false };
    slot.w.onmessage = (e) => {
      const { id, ok, res, error } = e.data;
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      p.slot.busy = false;
      waiters.shift()?.();
      ok ? p.resolve(res) : p.reject(new Error(error));
      scheduleIdle();
    };
    pool.push(slot);
  }
}

function scheduleIdle() {
  if (pending.size) return;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(disposeLac, 60_000); // giải phóng ~35 MB/worker khi không dùng
}

async function tag(lines: string[]): Promise<ChapterEnts> {
  ensurePool();
  let slot = pool.find((s) => !s.busy);
  while (!slot) {
    await new Promise<void>((r) => waiters.push(r));
    slot = pool.find((s) => !s.busy);
  }
  slot.busy = true;
  const id = ++seq;
  const s = slot;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, slot: s });
    s.w.postMessage({ id, lines });
  });
}

export function disposeLac() {
  for (const s of pool) s.w.terminate();
  pool = [];
  for (const [, p] of pending) p.reject(new Error('cancelled'));
  pending.clear();
  waiters.splice(0).forEach((r) => r());
}

// ---------------------------------------------------------------- nội dung chương
function sigOf(lines: string[]): string {
  // FNV-1a 32 bit + độ dài: đủ để biết nguyên văn có đổi không
  let h = 0x811c9dc5, n = 0;
  for (const l of lines) {
    for (let i = 0; i < l.length; i++) {
      h ^= l.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 10;
    h = Math.imul(h, 0x01000193);
    n += l.length + 1;
  }
  return `${(h >>> 0).toString(36)}:${n}`;
}

const cacheKey = (storyId: string, idx: number) => `ner3:${storyId}:${idx}`;

// Bộ xoá rác dùng chung (biên dịch regex một lần cho mỗi bản cấu hình) + chữ ký của bộ mẫu
let junkMemo: { cfg: unknown; cleaner: JunkCleaner; sig: string } | null = null;
function junk() {
  const cfg = appConfig.value;
  if (!junkMemo || junkMemo.cfg !== cfg) junkMemo = { cfg, cleaner: new JunkCleaner(cfg), sig: sigOf([JSON.stringify(cfg.junk)]) };
  return junkMemo;
}

/** Nguyên văn đã lưu của chương (tải về nếu cần) — null nếu chương chưa có nguyên văn. */
async function srcOf(story: Story, ch: Chapter, fetch: boolean, online = false): Promise<string[] | null> {
  try {
    // cả truyện: chỉ chương đã tải; vài chương quanh chỗ đang đọc (positions): dùng cả chương đang đọc online
    const src = fetch ? await ensureSource(story, ch, true) : online ? await sourceIfAvailable(story, ch) : (await getText(story.id, ch.idx, 'src')) || [];
    return src.length ? src : null;
  } catch {
    return null;
  }
}

/** LAC một chương: nhớ theo chữ ký (nguyên văn + bộ mẫu xoá rác); chỉ xoá rác + chạy model khi chưa có. */
async function chapterEnts(story: Story, ch: Chapter, src: string[]): Promise<{ ents: ChapterEnts; cached: boolean }> {
  const j = junk();
  const sig = `${sigOf(src)}|${j.sig}`;
  const hit = await kvGet<{ sig: string; ents: ChapterEnts } | null>(cacheKey(story.id, ch.idx), null);
  if (hit && hit.sig === sig) return { ents: hit.ents, cached: true };
  const ents = await tag(j.cleaner.apply(src));
  await kvSet(cacheKey(story.id, ch.idx), { sig, ents });
  return { ents, cached: false };
}

/** So sánh theo mã Unicode (như sorted() của Python). */
export function cmpCodePoint(a: string, b: string): number {
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

function snippet(line: string, key: string, width = 14): string {
  const i = line.indexOf(key);
  if (i < 0) return '';
  const a = Math.max(0, i - width), b = Math.min(line.length, i + key.length + width);
  return (a ? '…' : '') + line.slice(a, b) + (b < line.length ? '…' : '');
}

/** Chương đã phân tích Names (có kết quả LAC lưu trên máy). */
export async function nerDone(storyId: string, idx: number): Promise<boolean> {
  return !!(await kvGet<unknown>(cacheKey(storyId, idx), null));
}

/** Số chương của truyện đã phân tích Names (có kết quả LAC lưu trên máy): hiện trên nút "Phân tích Names" của trang truyện. */
export async function nerAnalyzedCount(storyId: string): Promise<number> {
  return (await db()).count('kv', IDBKeyRange.bound(`ner3:${storyId}:`, `ner3:${storyId}:\uffff`));
}

// ---------------------------------------------------------------- phân tích
export async function analyzeStory(story: Story, opts: AnalyzeOpts = {}): Promise<NamesResult> {
  if (!(await blobGet('lac:weights'))) throw new Error('LAC_MISSING');
  const chs = await listChapters(story.id);
  const positions = (opts.positions ?? chs.map((_, i) => i)).filter((p) => p >= 0 && p < chs.length);
  const total = positions.length;
  // chỉ phân tích chương đã tải; chỉ tải thêm khi được yêu cầu rõ (fetchMissing: true)
  const fetchMissing = opts.fetchMissing === true && story.kind === 'web';
  const results: (ChapterEnts | null)[] = new Array(total).fill(null);
  const bodies = new Map<number, string[]>();
  let next = 0, done = 0, analyzed = 0, cached = 0, skipped = 0;
  let failure: Error | null = null;
  const conc = poolSize() + (fetchMissing ? 6 : 2); // vài luồng tải nguyên văn chạy trước LAC
  const runOne = async () => {
    while (next < total && !failure) {
      if (opts.cancel?.cancelled) return;
      const i = next++;
      const ch = chs[positions[i]];
      const src = await srcOf(story, ch, fetchMissing, !!opts.positions);
      if (opts.cancel?.cancelled) return;
      if (!src) skipped++;
      else {
        try {
          const r = await chapterEnts(story, ch, src);
          results[i] = r.ents;
          r.cached ? cached++ : analyzed++;
          if (total <= 50) bodies.set(i, src); // giữ để lấy ngữ cảnh (phạm vi nhỏ)
        } catch (e) {
          failure = e as Error;
          return;
        }
      }
      done++;
      opts.onProgress?.({ phase: 'lac', done, total });
    }
  };
  await Promise.all(Array.from({ length: Math.min(conc, Math.max(1, total)) }, runOne));
  if (opts.cancel?.cancelled) throw new Error('cancelled');
  if (failure) throw failure;

  // cộng dồn theo thứ tự chương
  const totals = new Map<string, Record<string, number>>();
  const firstType = new Map<string, string>();
  const firstCh = new Map<string, number>();
  results.forEach((ents, i) => {
    if (!ents) return;
    for (const [key, tc] of Object.entries(ents)) {
      let d = totals.get(key);
      if (!d) totals.set(key, (d = {}));
      for (const [t, c] of Object.entries(tc)) {
        d[t] = (d[t] || 0) + c;
        if (!firstType.has(key)) firstType.set(key, t);
      }
      if (!firstCh.has(key)) firstCh.set(key, i);
    }
  });
  opts.onProgress?.({ phase: 'build', done: 0, total: 1 });
  const candidates = await buildCandidates(story, totals, firstType, firstCh);

  // ngữ cảnh: dòng đầu tiên chứa tên ở chương xuất hiện đầu tiên
  const need = new Map<number, NameCandidate[]>();
  for (const c of candidates) {
    const arr = need.get(c.chapter) || [];
    arr.push(c);
    need.set(c.chapter, arr);
  }
  const ctxLines = new Map<string, string[]>();
  for (const [i, list] of need) {
    const body = bodies.get(i) || (await srcOf(story, chs[positions[i]], false, !!opts.positions)) || [];
    for (const c of list) {
      const line = body.find((l) => l.includes(c.han));
      c.sample = line ? snippet(line.trim(), c.han) : '';
      c.chapter = positions[i];
      ctxLines.set(c.dictKey, body.filter((l) => l.includes(c.han)).map(toSimplified));
    }
  }
  // tên dính chữ của từ bên cạnh (陈迹若 = 陈迹 + 若有所思): bỏ tick sẵn, không đổi danh sách ứng viên
  const storyKeys = new Set((await listNames(story.id)).map((n) => toSimplified(n.han)));
  await markSplitNames(candidates, countBySimplified(totals), storyKeys, ctxLines);
  await markCommonWords(candidates, ctxLines);
  return { candidates, chapters: total, analyzed, cached, skipped, first: positions[0] ?? 0, last: positions[total - 1] ?? 0 };
}

async function buildCandidates(
  story: Story,
  totals: Map<string, Record<string, number>>,
  firstType: Map<string, string>,
  firstCh: Map<string, number>,
): Promise<NameCandidate[]> {
  const s = settings.value;
  const minL = Math.max(1, Math.min(s.nerMinLen, s.nerMaxLen)), maxL = Math.max(s.nerMinLen, s.nerMaxLen);
  const minF = Math.max(1, s.nerMinFreq);
  const want = new Set<string>(s.nerTypes?.length ? s.nerTypes : NER_TYPES);
  const keep: { key: string; sel: Record<string, number>; count: number }[] = [];
  for (const [key, tc] of totals) {
    const len = [...key].length;
    if (len < minL || len > maxL) continue;
    const sel: Record<string, number> = {};
    let count = 0;
    for (const [t, n] of Object.entries(tc)) {
      if (!want.has(t)) continue;
      sel[t] = n;
      count += n;
    }
    if (count < minF) continue;
    keep.push({ key, sel, count });
  }
  if (!keep.length) return [];
  // âm Hán Việt của từng chữ: PhienAm của từ điển QT, thử chữ gốc rồi chữ giản thể; lấy âm đầu tiên
  const readings = new Map<string, string>();
  const chars = new Set<string>();
  for (const k of keep) for (const c of k.key) if (c !== '·' && c !== '・') chars.add(c);
  for (const c of chars) {
    const v = (await dictStore.get('phienam', c)) || (await dictStore.get('phienam', toSimplified(c)));
    if (v) readings.set(c, firstMeaning(v));
  }
  const storyNames = new Map((await listNames(story.id)).map((n) => [toSimplified(n.han), n.vi]));
  const out: NameCandidate[] = [];
  for (const k of keep) {
    const dictKey = toSimplified(k.key);
    const person = firstType.get(k.key) === 'PER';
    const { vi, complete } = hanVietName(k.key, readings, person);
    const exists = storyNames.get(dictKey) ?? null;
    const inNames = await dictStore.get('name', dictKey);
    const type = (Object.entries(k.sel).sort((a, b) => b[1] - a[1])[0][0] || 'PER') as NerType;
    out.push({
      han: k.key, dictKey, vi, pinyin: pinyinName(k.key, person), type, count: k.count, complete, exists, inNames,
      current: '', sample: '', chapter: firstCh.get(k.key) ?? 0, checked: exists === null && complete,
    });
  }
  // convert hiện tại của từng tên
  try {
    const cur = await engine.translateLines(out.map((c) => c.dictKey), await dictStore.storyNames(story.id));
    cur.forEach((r, i) => (out[i].current = r.text));
  } catch {
    /* không bắt buộc */
  }
  return out.sort((a, b) => cmpCodePoint(a.han, b.han));
}

/** Nội dung file Name: `Hán=Hán Việt`, sắp theo mã Unicode, LF, không dòng trống, không xuống dòng cuối. */
export function exportNames(cands: NameCandidate[]): string {
  const rows = new Map<string, string>();
  const clean = (x?: string) => (x || '').split(/\s+/).filter(Boolean).join(' ');
  for (const c of cands) {
    const v = clean(c.vi);
    const py = clean(c.pinyin).replace(/[=|]/g, '');
    if (c.han && v && !c.han.includes('=')) rows.set(c.han, py ? `${v}|${py}` : v);
  }
  return [...rows.keys()].sort(cmpCodePoint).map((k) => `${k}=${rows.get(k)}`).join('\n');
}

/** Name_<Tên_truyện_không_dấu>_<yyyymmdd_hhmmss>.txt */
export function exportFileName(story: Story, now = new Date()): string {
  const slug = (s: string) =>
    s.normalize('NFD').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const p = (n: number) => String(n).padStart(2, '0');
  const ts = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `Name_${slug(story.viName || '') || slug(story.name || '') || 'Truyen'}_${ts}.txt`;
}

/**
 * Tự động phân tích các chương idxs (chương đang đọc + 3 chương sau) và lưu tên được tick sẵn
 * (chưa có trong từ điển riêng của truyện, đủ phiên âm) vào từ điển riêng của truyện. Trả về số tên mới.
 */
const autoRunning = new Set<string>();
export async function autoNames(story: Story, idxs: number[]): Promise<number> {
  if (story.lang !== 'zh' || !idxs.length) return 0;
  if (!(await blobGet('lac:weights'))) return 0;
  const chs = await listChapters(story.id);
  const positions = idxs.map((i) => chs.findIndex((c) => c.idx === i)).filter((p) => p >= 0);
  if (!positions.length) return 0;
  const lock = `${story.id}:${positions.join(',')}`;
  if (autoRunning.has(lock)) return 0;
  autoRunning.add(lock);
  try {
    const res = await analyzeStory(story, { positions });
    const pick = res.candidates.filter((c) => c.checked);
    if (pick.length) await putNames(pick.map((c) => ({ storyId: story.id, han: c.han, vi: c.vi, pinyin: c.pinyin, type: c.type, count: c.count })));
    await noteSkipped(story.id, res.candidates.filter((c) => c.exists === null && (c.split || c.common)));
    return pick.length;
  } catch {
    return 0;
  } finally {
    autoRunning.delete(lock);
  }
}

// ---------------------------------------------------------------- tên bỏ qua
/**
 * Tên KHÔNG được tự lưu vì có thể dính chữ của từ bên cạnh (`split`) hoặc trùng từ thường (`common`): gom lại theo truyện
 * (kv `ner:skip:<id>`, cộng dồn số lần gặp) để người dùng tự xem và thêm ở Từ điển riêng của truyện.
 */
export interface SkippedName {
  han: string;
  vi: string;
  pinyin: string;
  type: NerType;
  count: number;
  /** tên đã biết mà tên này có vẻ dính chữ (splitGuard) */
  split?: string;
  /** nghĩa từ thường trùng (markCommonWords) */
  common?: string;
  /** ngữ cảnh ở chương đầu tiên gặp */
  sample: string;
}
const skipKey = (id: string) => `ner:skip:${id}`;
let skipChain: Promise<unknown> = Promise.resolve();
function noteSkipped(storyId: string, cands: NameCandidate[]): Promise<unknown> {
  if (!cands.length) return skipChain;
  return (skipChain = skipChain
    .then(async () => {
      const list = await kvGet<SkippedName[]>(skipKey(storyId), []);
      const by = new Map(list.map((x) => [x.han, x] as const));
      for (const c of cands) {
        const old = by.get(c.dictKey);
        if (old) old.count = Math.max(old.count, c.count); // cùng chương có thể được phân tích lại (khi đọc): không cộng dồn
        else by.set(c.dictKey, { han: c.dictKey, vi: c.vi, pinyin: c.pinyin, type: c.type, count: c.count, split: c.split, common: c.common, sample: c.sample });
      }
      await kvSet(skipKey(storyId), [...by.values()]);
    })
    .catch(() => {}));
}
/** Tên bỏ qua của truyện (bỏ các tên đã có trong từ điển riêng), nhiều lần gặp trước. */
export async function getSkipped(storyId: string): Promise<SkippedName[]> {
  await skipChain;
  const have = new Set((await listNames(storyId)).map((n) => n.han));
  return (await kvGet<SkippedName[]>(skipKey(storyId), [])).filter((x) => !have.has(x.han)).sort((a, b) => b.count - a.count);
}
/** Thêm các tên đã chọn vào từ điển riêng của truyện; trả về danh sách bỏ qua còn lại. */
export async function addSkipped(storyId: string, picked: SkippedName[]): Promise<SkippedName[]> {
  if (picked.length) await putNames(picked.map((x) => ({ storyId, han: x.han, vi: x.vi.trim(), pinyin: x.pinyin.trim(), type: x.type, count: x.count })));
  return getSkipped(storyId);
}
