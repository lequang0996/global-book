/**
 * Phân tích Names chạy nền (menu thanh trên → "Phân tích Names", giống Tải xuống / Biên tập): mỗi lần một truyện,
 * phân tích các chương đã tải (analyzeStory), xong thì TỰ LƯU vào từ điển riêng của truyện các tên mới được tích sẵn,
 * bỏ qua tên dính chữ của từ bên cạnh (`split`) và tên trùng từ thường của VietPhrase (`common`) — hai loại này
 * splitGuard.ts đã bỏ tick sẵn. Danh sách lưu kv `ner:queue`, mở lại app thì làm tiếp.
 */
import { signal } from '@preact/signals';
import { getStory, kvGet, kvSet, putNames, type Story } from './db';
import { analyzeStory, type NameCandidate } from './ner/analyze';

export type NerState = 'queued' | 'running' | 'done' | 'error';
export interface NerJob {
  storyId: string;
  state: NerState;
  done: number;
  total: number;
  at: number;
  /** số tên mới đã tự lưu */
  saved?: number;
  /** số tên bỏ qua vì dính chữ / trùng từ thường */
  skipped?: number;
  /** số chương đã phân tích (đã tải) */
  chapters?: number;
  error?: string;
}

export const nerJobs = signal<Record<string, NerJob>>({});
let cancel: { cancelled: boolean } | null = null;
let runningId = '';

function set(id: string, j: NerJob | null) {
  const next = { ...nerJobs.value };
  if (j) next[id] = j;
  else delete next[id];
  nerJobs.value = next;
}
const patch = (id: string, p: Partial<NerJob>) => {
  const j = nerJobs.value[id];
  if (j) set(id, { ...j, ...p });
};
function persist() {
  const ids = Object.values(nerJobs.value)
    .filter((j) => j.state === 'queued' || j.state === 'running')
    .sort((a, b) => a.at - b.at)
    .map((j) => j.storyId);
  void kvSet('ner:queue', ids);
}

/** Số truyện đang phân tích / chờ (huy hiệu ở menu). */
export const nerActiveCount = () => Object.values(nerJobs.value).filter((j) => j.state === 'queued' || j.state === 'running').length;

/** Xếp truyện vào hàng phân tích. false: truyện đã có trong hàng. */
export function startNer(story: Story): boolean {
  const j = nerJobs.value[story.id];
  if (j && (j.state === 'queued' || j.state === 'running')) return false;
  set(story.id, { storyId: story.id, state: 'queued', done: 0, total: story.chapterCount || 0, at: Date.now() });
  persist();
  void pump();
  return true;
}

export function cancelNer(id: string) {
  if (runningId === id && cancel) cancel.cancelled = true;
  set(id, null);
  persist();
}

export function clearNerFinished() {
  const next = { ...nerJobs.value };
  for (const [id, j] of Object.entries(next)) if (j.state === 'done' || j.state === 'error') delete next[id];
  nerJobs.value = next;
}

/** Tên được tự lưu: đang tích sẵn, chưa có trong từ điển riêng, không dính chữ, không trùng từ thường. */
export function autoPick(cands: NameCandidate[]): { pick: NameCandidate[]; skipped: number } {
  const byKey = new Map<string, NameCandidate>();
  let skipped = 0;
  for (const c of cands) {
    if (c.exists !== null) continue;
    if (c.split || c.common) {
      skipped++;
      continue;
    }
    if (!c.checked || !c.vi.trim() || c.vi.includes('=')) continue;
    if (!byKey.has(c.dictKey)) byKey.set(c.dictKey, c);
  }
  return { pick: [...byKey.values()], skipped };
}

async function pump() {
  if (runningId) return;
  const next = Object.values(nerJobs.value)
    .filter((j) => j.state === 'queued')
    .sort((a, b) => a.at - b.at)[0];
  if (!next) return;
  const id = next.storyId;
  const story = await getStory(id);
  if (!story) {
    set(id, null);
    persist();
    return pump();
  }
  runningId = id;
  const c = (cancel = { cancelled: false });
  patch(id, { state: 'running', done: 0 });
  try {
    const r = await analyzeStory(story, { cancel: c, onProgress: (p) => p.phase === 'lac' && patch(id, { done: p.done, total: p.total }) });
    const { pick, skipped } = autoPick(r.candidates);
    if (pick.length) await putNames(pick.map((x) => ({ storyId: id, han: x.dictKey, vi: x.vi.trim(), pinyin: x.pinyin.trim(), type: x.type, count: x.count })));
    patch(id, { state: 'done', saved: pick.length, skipped, chapters: r.chapters - r.skipped });
  } catch (e) {
    const m = (e as Error).message;
    if (m !== 'cancelled') patch(id, { state: 'error', error: m });
  } finally {
    runningId = '';
    cancel = null;
    persist();
  }
  void pump();
}

/** Mở app: làm tiếp các truyện còn trong hàng. */
export async function restoreNer() {
  const ids = await kvGet<string[]>('ner:queue', []);
  for (const id of ids) {
    const story = await getStory(id);
    if (story) startNer(story);
  }
}
