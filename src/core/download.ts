/**
 * Tải nguyên văn chương (truyện online) để đọc offline / xuất EPUB / phân tích tên.
 * Plus (hoặc gói miễn phí đã mở khoá truyện bằng linh thạch): 1 luồng, nghỉ 1 giây mỗi chương.
 * Pro: 2 luồng, nghỉ 500 ms mỗi chương.
 */
import { signal } from '@preact/signals';
import { getStory, putStory, type Chapter, type Story } from './db';
import { ensureSource } from './library';
import { isPremium, isPro, settings, patchSettings } from './settings';

export interface DlJob {
  total: number;
  done: number;
  failed: number;
  running: boolean;
}

/** Tiến độ theo truyện. */
export const dlJobs = signal<Record<string, DlJob>>({});
/** Chương vừa tải xong trong phiên (để danh sách chương cập nhật ngay). */
export const dlDone = signal<Record<string, Set<number>>>({});

const cancelled = new Set<string>();
const pending = new Map<string, Chapter[]>();

export const DL_UNLOCK_COST = 500;
/** Gói miễn phí tải lẻ từng chương: 1 linh thạch / chương (hoàn lại nếu tải lỗi). */
export const DL_CHAPTER_COST = 1;
const paid = new Map<string, number>(); // `${storyId}|${idx}` -> số linh thạch đã trả
export const canDownload = (story: Story) => isPremium() || !!story.dlUnlocked;
export const dlSpeed = () => (isPro() ? { threads: 2, delay: 500 } : { threads: 1, delay: 1000 });

export async function markUnlocked(story: Story) {
  const s = (await getStory(story.id)) || story;
  s.dlUnlocked = true;
  story.dlUnlocked = true;
  await putStory(s);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setJob(id: string, j: DlJob | null) {
  const next = { ...dlJobs.value };
  if (j) next[id] = j;
  else delete next[id];
  dlJobs.value = next;
}

export function isDownloaded(c: Chapter) {
  return c.hasSource || !!dlDone.value[c.storyId]?.has(c.idx);
}

/** Thêm chương vào hàng tải của truyện (bỏ qua chương đã có). Chạy nền, có thể huỷ. */
export function isQueued(storyId: string, idx: number) {
  return !!pending.get(storyId)?.some((c) => c.idx === idx) || active.has(`${storyId}|${idx}`);
}
const active = new Set<string>();

/** cost: số linh thạch đã trả cho mỗi chương (tải lẻ ở gói miễn phí) — hoàn lại nếu tải lỗi. */
export function downloadChapters(story: Story, chapters: Chapter[], cost = 0) {
  if (story.kind !== 'web') return;
  const want = chapters.filter((c) => !isDownloaded(c) && c.url && !isQueued(story.id, c.idx));
  if (!want.length) return;
  if (cost) for (const c of want) paid.set(`${story.id}|${c.idx}`, cost);
  const job = dlJobs.value[story.id];
  if (job?.running) {
    const q = pending.get(story.id) || [];
    const seen = new Set(q.map((c) => c.idx));
    for (const c of want) if (!seen.has(c.idx)) q.push(c);
    pending.set(story.id, q);
    setJob(story.id, { ...job, total: job.total + want.length });
    return;
  }
  cancelled.delete(story.id);
  pending.set(story.id, [...want]);
  setJob(story.id, { total: want.length, done: 0, failed: 0, running: true });
  void run(story);
}

export function cancelDownload(storyId: string) {
  cancelled.add(storyId);
  // chương đã trả linh thạch mà chưa tải -> hoàn lại
  let back = 0;
  for (const c of pending.get(storyId) || []) {
    const k = `${storyId}|${c.idx}`;
    back += paid.get(k) || 0;
    paid.delete(k);
  }
  if (back) patchSettings({ stones: settings.value.stones + back });
  pending.delete(storyId);
}

async function run(story: Story) {
  const id = story.id;
  const { threads, delay } = dlSpeed();
  const worker = async () => {
    for (;;) {
      if (cancelled.has(id)) return;
      const ch = pending.get(id)?.shift();
      if (!ch) return;
      let ok = false;
      const key = `${id}|${ch.idx}`;
      active.add(key);
      try {
        ok = (await ensureSource(story, ch, true)).length > 0;
      } catch {
        ok = false;
      }
      active.delete(key);
      const refund = paid.get(key);
      paid.delete(key);
      if (!ok && refund) patchSettings({ stones: settings.value.stones + refund });
      const j = dlJobs.value[id];
      if (j) setJob(id, { ...j, done: j.done + 1, failed: j.failed + (ok ? 0 : 1) });
      if (ok) {
        const set = new Set(dlDone.value[id] || []);
        set.add(ch.idx);
        dlDone.value = { ...dlDone.value, [id]: set };
      }
      await sleep(delay);
    }
  };
  await Promise.all(Array.from({ length: threads }, worker));
  const j = dlJobs.value[id];
  setJob(id, j ? { ...j, running: false } : null);
  pending.delete(id);
  cancelled.delete(id);
}
