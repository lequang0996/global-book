import { t } from '../i18n';
/**
 * Hàng đợi biên tập/dịch chạy nền (từng chương một).
 * Tự động: khi mở chương N -> xếp chương N và 3 chương tiếp theo (hoặc toàn bộ truyện nếu cấu hình "full").
 */
import { signal, computed } from '@preact/signals';
import { getChapter, getStory, getText, listChapters, type Story } from './db';
import { editChapter, translateChapter, findEdited } from './editor';
import { settings, readingLang } from './settings';
import type { CancelToken } from './gemini';
import { dictStore } from './qt/dict';
import { ensureSource } from './library';
import { autoNames } from './ner/analyze';
import { canDownload, downloadChapters, isDownloaded, isQueued, DL_CHAPTER_COST } from './download';
import { spendStones } from './stones';

export interface Job {
  storyId: string;
  idx: number;
  kind: 'edit' | 'tr:en';
  /** Biên tập lại dù đã có bản biên tập (bỏ qua bản trên máy và trên Drive). */
  force?: boolean;
}
export interface JobState extends Job {
  progress: number;
  label: string;
}

export const queue = signal<Job[]>([]);
export const current = signal<JobState | null>(null);
export const logLines = signal<string[]>([]);
export const lastError = signal<string>('');
export const queueBusy = computed(() => !!current.value || queue.value.length > 0);
/** Tăng mỗi khi một chương xong, để màn hình đọc tải lại nội dung. */
export const doneTick = signal(0);
export const doneJob = signal<Job | null>(null);

let cancel: CancelToken = { cancelled: false };
let running = false;

export function log(m: string) {
  const t = new Date().toLocaleTimeString();
  logLines.value = [...logLines.value.slice(-199), `${t}  ${m}`];
}

// ---------------------------------------------------------------- chương lỗi trong ngày
const FAIL_KEY = 'gb.editFail';
const today = () => new Date().toISOString().slice(0, 10);
const failKey = (j: Job) => `${j.storyId}|${j.idx}|${j.kind}`;
function failMap(): Record<string, string> {
  try {
    const m = JSON.parse(localStorage.getItem(FAIL_KEY) || '{}') as Record<string, string>;
    const d = today();
    for (const k of Object.keys(m)) if (m[k] !== d) delete m[k]; // chỉ giữ lỗi của hôm nay
    return m;
  } catch {
    return {};
  }
}
function markFailed(j: Job) {
  const m = failMap();
  m[failKey(j)] = today();
  localStorage.setItem(FAIL_KEY, JSON.stringify(m));
}
/** Chương đã thử đủ 3 lần hôm nay mà vẫn lỗi -> không tự xếp lại (nút "Biên tập lại" vẫn dùng được). */
export const failedToday = (j: Job) => !!failMap()[failKey(j)];

const same = (a: Job, b: Job) => a.storyId === b.storyId && a.idx === b.idx && a.kind === b.kind;

export function enqueue(jobs: Job[], front = false) {
  const cur = current.value;
  const fresh = jobs.filter((j) => !(cur && same(cur, j)) && !queue.value.some((q) => same(q, j)));
  if (!fresh.length) return;
  queue.value = front ? [...fresh, ...queue.value] : [...queue.value, ...fresh];
  void pump();
}

export function stopAll() {
  cancel.cancelled = true;
  queue.value = [];
}

async function done(job: Job): Promise<boolean> {
  return !!(await getText(job.storyId, job.idx, job.kind));
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.value.length) {
      const [job, ...rest] = queue.value;
      queue.value = rest;
      if (!job.force && (await done(job))) continue;
      const story = await getStory(job.storyId);
      const ch = await getChapter(job.storyId, job.idx);
      if (!story || !ch) continue;
      cancel = { cancelled: false };
      current.value = { ...job, progress: 0, label: `${story.viName || story.name} · ${ch.viTitle || ch.title || ch.number}` };
      try {
        const onP = (p: number) => current.value && (current.value = { ...current.value, progress: p });
        // tên riêng của chương được phân tích trước để convert/biên tập dùng đúng tên
        if (story.lang === 'zh') {
          await ensureSource(story, ch).catch(() => {});
          const n = await autoNames(story, [ch.idx]);
          if (n) log(`NER +${n}`);
        }
        if (job.kind === 'edit') await editChapter(story, ch, cancel, log, onP, !!job.force);
        else await translateChapter(story, ch, 'en', cancel, log, onP);
        doneJob.value = job;
        doneTick.value++;
        // chương đã xong: bỏ các mục trùng còn chờ (không bắt buộc) để giao diện không còn báo "đang biên tập"
        queue.value = queue.value.filter((q) => q.force || !same(q, job));
      } catch (e) {
        const msg = (e as Error).message || String(e);
        if ((e as any).code === 'cancel') {
          log('⏹');
          break;
        }
        lastError.value = (e as any).code === 'nokey' ? t('geminiNoKey') : msg;
        log(`✗ ${msg}`);
        // hết 3 lượt thử lại của chương: hôm nay máy này không tự thử lại nữa (người khác / hôm sau sẽ thử)
        if (!['quota', 'nokey', 'key'].includes((e as any).code)) markFailed(job);
        if ((e as any).code === 'quota' || (e as any).code === 'nokey' || (e as any).code === 'key') {
          queue.value = [];
          break;
        }
      } finally {
        current.value = null;
      }
    }
  } finally {
    running = false;
    current.value = null;
  }
}

/** Tự động xếp hàng sau khi mở chương idx. */
export async function autoQueue(story: Story, idx: number) {
  const mode = settings.value.autoEdit;
  if (!settings.value.geminiKeys.some((k) => k.trim())) return pullShared(story, idx); // chưa có API key -> chỉ lấy bản dùng chung
  if (story.lang === 'zh' && !(await dictStore.ready())) return;
  const chs = await listChapters(story.id);
  const kind: Job['kind'] = readingLang() === 'en' ? 'tr:en' : 'edit';
  const targets = mode === 'full' ? chs.filter((c) => c.idx >= idx) : chs.filter((c) => c.idx >= idx && c.idx <= idx + 3);
  let broke = false;
  const jobs: Job[] = [];
  for (const c of targets) {
    if (!c.number) continue; // chương không có số (lời cảm tạ, thông báo…): bỏ qua
    if (kind === 'edit' && c.edited) continue;
    const job: Job = { storyId: story.id, idx: c.idx, kind };
    if (failedToday(job)) continue;
    // chương sau chưa tải (gói miễn phí, truyện chưa mở khoá): tự tải + biên tập, trừ 1 linh thạch/chương
    // (hoàn lại nếu tải lỗi); hết linh thạch -> không tự biên tập các chương chưa mở khoá nữa
    if (c.idx !== idx && story.kind === 'web' && !isDownloaded(c) && !canDownload(story)) {
      if (broke) continue;
      if (!isQueued(story.id, c.idx)) {
        if (!spendStones(DL_CHAPTER_COST)) {
          broke = true;
          continue;
        }
        downloadChapters(story, [c], DL_CHAPTER_COST);
      }
    }
    jobs.push(job);
  }
  enqueue(jobs);
}

/**
 * Không có API key: chỉ lấy bản biên tập người khác đã đẩy lên Drive (chương đang đọc + 3 chương sau), không gọi Gemini.
 * (Có API key thì editChapter cũng kiểm tra Drive trước khi biên tập.)
 */
const pulling = new Set<string>();
async function pullShared(story: Story, idx: number) {
  const chs = (await listChapters(story.id)).filter((c) => c.idx >= idx && c.idx <= idx + 3 && !c.edited && c.number);
  for (const ch of chs) {
    const k = `${story.id}|${ch.idx}`;
    if (pulling.has(k)) continue;
    pulling.add(k);
    try {
      if (await findEdited(story, ch, log)) {
        const job: Job = { storyId: story.id, idx: ch.idx, kind: 'edit' };
        doneJob.value = job;
        doneTick.value++;
      }
    } finally {
      pulling.delete(k);
    }
  }
}
