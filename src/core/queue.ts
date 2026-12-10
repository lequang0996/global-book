import { t } from '../i18n';
/**
 * Hàng đợi biên tập/dịch chạy nền (từng chương một).
 * Tự động: khi mở chương N -> xếp chương N và 3 chương tiếp theo (hoặc toàn bộ truyện nếu cấu hình "full").
 */
import { signal, computed } from '@preact/signals';
import { getChapter, getStory, getText, listChapters, type Story } from './db';
import { ChallengeError, bgPaused } from './web/webpage';
import { editChapter, translateChapter, findEdited, syncUploads } from './editor';
import { settings, translating, trKind, isPro } from './settings';
import type { CancelToken } from './gemini';
import { dictStore } from './qt/dict';
import { ensureSource } from './library';
import { autoNames } from './ner/analyze';

export interface Job {
  storyId: string;
  idx: number;
  kind: 'edit' | `tr:${string}`;
  /** Biên tập lại dù đã có bản biên tập (bỏ qua bản trên máy và trên Drive). */
  force?: boolean;
}
export interface JobState extends Job {
  progress: number;
  label: string;
}

export const queue = signal<Job[]>([]);
/** Các chương đang biên tập (tối đa MAX_PARALLEL cùng lúc). */
export const active = signal<JobState[]>([]);
export const current = computed<JobState | null>(() => active.value[0] ?? null);
const MAX_PARALLEL = 2; // số lệnh gọi Gemini chạy cùng lúc
export const logLines = signal<string[]>([]);
export const lastError = signal<string>('');
/** Chương gặp lỗi ("storyId|idx"); rỗng = lỗi chung (hết quota, chưa có key…) hiện ở mọi chương. */
export const lastErrorAt = signal<string>('');
export const queueBusy = computed(() => active.value.length > 0 || queue.value.length > 0);
/** Tăng mỗi khi một chương xong, để màn hình đọc tải lại nội dung. */
export const doneTick = signal(0);
export const doneJob = signal<Job | null>(null);

let cancel: CancelToken = { cancelled: false };
let workers = 0;

export function log(m: string) {
  const t = new Date().toLocaleTimeString();
  logLines.value = [...logLines.value.slice(-199), `${t}  ${m}`];
}

// ---------------------------------------------------------------- chương lỗi trong ngày
const FAIL_KEY = 'gb.editFail2';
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
  const fresh = jobs.filter((j) => !active.value.some((a) => same(a, j)) && !queue.value.some((q) => same(q, j)));
  if (!fresh.length) return;
  queue.value = front ? [...fresh, ...queue.value] : [...queue.value, ...fresh];
  void pump();
}

/** Bỏ mọi chương đang chờ của một truyện (khi xoá truyện). Chương đang chạy dở tự bỏ qua vì truyện không còn. */
export function dropStory(storyId: string) {
  queue.value = queue.value.filter((j) => j.storyId !== storyId);
}

export function stopAll() {
  cancel.cancelled = true;
  queue.value = [];
}

async function done(job: Job): Promise<boolean> {
  return !!(await getText(job.storyId, job.idx, job.kind));
}

function setActive(job: Job, patch: Partial<JobState> | null) {
  const rest = active.value.filter((a) => !same(a, job));
  if (!patch) return void (active.value = rest);
  const cur = active.value.find((a) => same(a, job));
  active.value = [...rest, { progress: 0, label: '', ...cur, ...job, ...patch }];
}

/** Chạy hàng đợi với tối đa MAX_PARALLEL chương cùng lúc. */
function pump() {
  if (!workers) cancel = { cancelled: false };
  while (workers < MAX_PARALLEL && queue.value.length) {
    workers++;
    void work().finally(() => workers--);
  }
}

async function work() {
  const my = cancel;
  while (queue.value.length && !my.cancelled) {
    const [job, ...rest] = queue.value;
    queue.value = rest;
    if (!job.force && (await done(job))) continue;
    const story = await getStory(job.storyId);
    const ch = await getChapter(job.storyId, job.idx);
    if (!story || !ch) continue;
    // chương chưa tải mà trang nguồn đang đòi xác minh: bỏ qua lặng lẽ, vẫn biên tập tiếp các chương đã tải
    if (!job.force && story.kind === 'web' && !ch.hasSource && bgPaused(story.url)) continue;
    setActive(job, { progress: 0, label: `${story.viName || story.name} · ${ch.viTitle || ch.title || ch.number}` });
    try {
      const onP = (p: number) => setActive(job, { progress: p });
      // tên riêng của chương được phân tích trước để convert/biên tập dùng đúng tên
      // bản dịch mà chương đã có bản biên tập: không cần phân tích tên lại (đỡ chờ), dịch luôn
      const skipNer = job.kind !== 'edit' && !!(await getText(story.id, ch.idx, 'edit'));
      if (story.lang === 'zh' && !skipNer) {
        await ensureSource(story, ch).catch(() => {});
        const n = await autoNames(story, [ch.idx]);
        if (n) log(`NER +${n}`);
      }
      if (job.kind === 'edit') await editChapter(story, ch, my, log, onP, !!job.force);
      else await translateChapter(story, ch, job.kind.slice(3), my, log, onP);
      doneJob.value = job;
      doneTick.value++;
      // chương đã xong: bỏ các mục trùng còn chờ (không bắt buộc) để giao diện không còn báo "đang biên tập"
      queue.value = queue.value.filter((q) => q.force || !same(q, job));
    } catch (e) {
      const msg = (e as Error).message || String(e);
      const code = (e as any).code;
      if (code === 'cancel') {
        log('⏹');
        return;
      }
      // trang nguồn đòi xác minh (chạy nền không hiện trang xác minh): dừng hàng chờ, không tính là chương lỗi
      if (e instanceof ChallengeError) {
        log(`⏸ ${msg}`);
        continue;
      }
      lastErrorAt.value = ['quota', 'nokey', 'key', 'busy'].includes(code) ? '' : `${job.storyId}|${job.idx}`;
      lastError.value =
        code === 'nokey' ? t('geminiNoKey') : code === 'quota' ? t('geminiQuota') : code === 'busy' ? t('geminiBusy') : code === 'safety' ? t('geminiSafety') : msg;
      log(`✗ ${msg}`);
      // hết 3 lượt thử lại của chương: hôm nay máy này không tự thử lại nữa (người khác / hôm sau sẽ thử)
      // Gemini quá tải không phải lỗi của chương: không đánh dấu, lần mở sau / bấm "Dịch ngay" sẽ thử lại
      if (!['quota', 'nokey', 'key', 'busy'].includes(code)) markFailed(job);
      if (code === 'quota' || code === 'nokey' || code === 'key' || code === 'busy') {
        queue.value = [];
        return;
      }
    } finally {
      setActive(job, null);
    }
  }
}

/** Truyện nhập từ file EPUB/TXT: biên tập cần gói Pro (bản biên tập chỉ lưu trên máy, không lên Drive). */
export const canEditStory = (story: Story) => story.kind === 'web' || isPro();

/**
 * Tự biên tập nền sau khi mở chương idx: cả truyện, bắt đầu từ chương đang đọc (rồi các chương trước đó).
 * Mỗi chương: có bản trên Drive thì lấy về, chưa có thì biên tập rồi tải lên (editChapter).
 * Chỉ chạy một truyện một lúc (mở truyện khác thì bỏ hàng chờ của truyện cũ).
 */
export async function autoQueue(story: Story, idx: number) {
  if (!canEditStory(story)) return; // truyện nhập từ file: chỉ gói Pro được biên tập
  if (!settings.value.geminiKeys.some((k) => k.trim())) return pullShared(story, idx); // chưa có API key -> chỉ lấy bản dùng chung
  if (story.lang === 'zh' && !(await dictStore.ready())) return;
  const chs = await listChapters(story.id);
  if (!translating()) void syncUploads(story, chs, log); // chương đã biên tập trên máy mà Drive chưa có
  const kind: Job['kind'] = translating() ? trKind() : 'edit';
  const at = Math.max(0, chs.findIndex((c) => c.idx === idx));
  const ordered = [...chs.slice(at), ...chs.slice(0, at)];
  const jobs: Job[] = [];
  for (const c of ordered) {
    if (!c.number) continue; // chương không có số (lời cảm tạ, thông báo…): bỏ qua
    if (kind === 'edit' && c.edited) continue;
    const job: Job = { storyId: story.id, idx: c.idx, kind };
    if (failedToday(job)) continue;
    jobs.push(job);
  }
  // một truyện một lúc: giữ việc người dùng tự bấm (force), thay hàng chờ tự động bằng thứ tự mới
  queue.value = queue.value.filter((q) => q.force);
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
