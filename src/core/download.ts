/**
 * Tải nguyên văn chương (truyện online) để đọc offline / xuất EPUB / phân tích tên.
 * Miễn phí với mọi gói: 1 luồng, 1 chương / giây; chương lỗi được thử lại một lượt ở cuối, vẫn lỗi thì bỏ qua.
 */
import { signal } from '@preact/signals';
import { type Chapter, type Story } from './db';
import { ensureSource } from './library';
import { ChallengeError } from './web/webpage';
import { siteFor } from './web/sites';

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
const active = new Set<string>();
const DELAY = 1000; // 1 chương / giây (trang không có Cloudflare)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Khoảng chờ trước chương tiếp theo: theo trang nguồn (Cloudflare: ngẫu nhiên 3–5 s), mặc định 1 s. */
export function chapterDelay(story: Story): number {
  const d = story.kind === 'web' ? siteFor(story.url)?.dlDelay : undefined;
  return d ? Math.round(d[0] + Math.random() * (d[1] - d[0])) : DELAY;
}
/** Nhịp tải để hiện cho người dùng ("1" hoặc "3–5" giây). */
export function chapterPace(story: Story): string {
  const d = story.kind === 'web' ? siteFor(story.url)?.dlDelay : undefined;
  return d ? `${d[0] / 1000}–${d[1] / 1000}` : '1';
}

function setJob(id: string, j: DlJob | null) {
  const next = { ...dlJobs.value };
  if (j) next[id] = j;
  else delete next[id];
  dlJobs.value = next;
}

export function isDownloaded(c: Chapter) {
  return c.hasSource || !!dlDone.value[c.storyId]?.has(c.idx);
}

export function isQueued(storyId: string, idx: number) {
  return !!pending.get(storyId)?.some((c) => c.idx === idx) || active.has(`${storyId}|${idx}`);
}

/** Thêm chương vào hàng tải của truyện (bỏ qua chương đã có). Chạy nền, có thể huỷ. */
export function downloadChapters(story: Story, chapters: Chapter[]) {
  if (story.kind !== 'web') return;
  const want = chapters.filter((c) => !isDownloaded(c) && c.url && !isQueued(story.id, c.idx));
  if (!want.length) return;
  const job = dlJobs.value[story.id];
  if (job?.running) {
    pending.get(story.id)!.push(...want);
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
  pending.delete(storyId);
}

async function fetchOne(story: Story, ch: Chapter): Promise<boolean> {
  const key = `${story.id}|${ch.idx}`;
  active.add(key);
  try {
    return (await ensureSource(story, ch, true)).length > 0;
  } catch (e) {
    if (e instanceof ChallengeError) throw e; // trang đòi xác minh: dừng cả lượt tải
    return false;
  } finally {
    active.delete(key);
  }
}

function markDone(id: string, idx: number) {
  const set = new Set(dlDone.value[id] || []);
  set.add(idx);
  dlDone.value = { ...dlDone.value, [id]: set };
}

async function run(story: Story) {
  try {
    await runInner(story);
  } catch {
    // trang đòi xác minh (69shuba): dừng, các chương còn lại tính là chưa tải; người dùng mở chương để xác minh rồi tải lại
    const id = story.id;
    const left = pending.get(id)?.length || 0;
    const j = dlJobs.value[id];
    setJob(id, j ? { ...j, failed: j.failed + left, running: false } : null);
    pending.delete(id);
    cancelled.delete(id);
  }
}

async function runInner(story: Story) {
  const id = story.id;
  const failed: Chapter[] = [];
  for (;;) {
    if (cancelled.has(id)) break;
    const ch = pending.get(id)?.shift();
    if (!ch) break;
    const ok = await fetchOne(story, ch);
    if (ok) markDone(id, ch.idx);
    else failed.push(ch);
    const j = dlJobs.value[id];
    if (j) setJob(id, { ...j, done: j.done + 1 });
    await sleep(chapterDelay(story));
  }
  // thử lại một lượt các chương lỗi; vẫn lỗi thì bỏ qua
  let still = 0;
  for (const ch of failed) {
    if (cancelled.has(id)) {
      still++;
      continue;
    }
    if (await fetchOne(story, ch)) markDone(id, ch.idx);
    else still++;
    await sleep(chapterDelay(story));
  }
  const j = dlJobs.value[id];
  setJob(id, j ? { ...j, failed: still, running: false } : null);
  pending.delete(id);
  cancelled.delete(id);
}
