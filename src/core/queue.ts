import { t } from '../i18n';
/**
 * Hàng đợi biên tập/dịch chạy nền (từng chương một).
 * Tự động: khi mở chương N -> xếp chương N và 3 chương tiếp theo (hoặc toàn bộ truyện nếu cấu hình "full").
 */
import { signal, computed } from '@preact/signals';
import { getChapter, getStory, getText, kvGet, kvSet, listChapters, type Story } from './db';
import { ChallengeError, bgPaused } from './web/webpage';
import { editChapter, translateChapter } from './editor';
import { settings, translating, trKind, canEdit } from './settings';
import { mtReady } from './resources';
import { mtParallel } from './mt/hachimi';
import type { CancelToken } from './gemini';
import { dictStore } from './qt/dict';
import { ensureSource, repairNumbers } from './library';
import { autoNames, nerDone } from './ner/analyze';
import { userEditable } from './text';

export interface Job {
  storyId: string;
  idx: number;
  kind: 'edit' | `tr:${string}`;
  /** Biên tập lại dù đã có bản biên tập (bỏ qua bản trên máy và trên Drive). */
  force?: boolean;
  /** Người dùng tự xếp ("Biên tập cả truyện"): giữ khi đổi chương, lưu trên máy, mở lại app thì làm tiếp. */
  user?: boolean;
}

/** Thống kê theo truyện cho mục "Biên tập" ở menu (giống Tải xuống). */
export interface EditStat {
  storyId: string;
  done: number;
  failed: number;
  at: number; // lúc xếp lần đầu (thứ tự hiện)
  ms: number; // tổng thời gian các chương đã xong
}
export const editStats = signal<Record<string, EditStat>>({});
const statOf = (id: string): EditStat => editStats.value[id] || { storyId: id, done: 0, failed: 0, at: Date.now(), ms: 0 };
function bumpStat(id: string, p: Partial<EditStat>) {
  editStats.value = { ...editStats.value, [id]: { ...statOf(id), ...p } };
}
/** số chương còn chờ / đang chạy của một truyện */
export const editPending = (id: string) => queue.value.filter((j) => j.storyId === id).length + active.value.filter((j) => j.storyId === id).length;
/** Thời gian còn lại ước lượng (ms): trung bình các chương đã xong (chưa có thì 30 giây/chương). */
export function editEta(id: string): number | null {
  const left = editPending(id);
  if (!left) return null;
  const st = statOf(id);
  return left * (st.done ? st.ms / st.done : 30_000);
}
// ---------------------------------------------------------------- "Tải xuống": biên tập chờ tải + Names xong hết
/**
 * Chủ app chốt: biên tập của "Tải xuống" chỉ bắt đầu khi truyện đã tải xong hết (hoặc hết lượt tải theo gói, `limit`)
 * và phân tích Names xong mọi chương đã tải. `dlBusy` do download.ts gắn vào (tránh import vòng); việc tự biên tập khi đọc
 * (không phải `user`) không phải chờ.
 */
let dlBusy: (storyId: string) => boolean = () => false;
export function setDlBusy(fn: (storyId: string) => boolean) {
  dlBusy = fn;
}
/** số lượt phân tích Names còn chờ theo truyện */
const nerBusy = new Map<string, number>();
const held = (j: Job) => !!j.user && (dlBusy(j.storyId) || (nerBusy.get(j.storyId) || 0) > 0);
/** truyện có chương biên tập đang chờ tải / Names xong */
export const editHeld = (id: string) => queue.value.some((j) => j.storyId === id && held(j));
/** Trạng thái tải / Names đổi: chạy các chương hết phải chờ. */
export function kickEdits() {
  if (queue.value.length) pump();
}

/** Bỏ các chương đang chờ của truyện (chương đang chạy dở vẫn làm xong). */
export function cancelEdit(id: string) {
  queue.value = queue.value.filter((j) => j.storyId !== id);
  persist();
}
export function clearEditFinished() {
  const next = { ...editStats.value };
  for (const id of Object.keys(next)) if (!editPending(id)) delete next[id];
  editStats.value = next;
}
/** Việc người dùng tự xếp: lưu trên máy (kv `ed:queue`). */
function persist() {
  void kvSet(
    'ed:queue',
    [...active.value, ...queue.value].filter((j) => j.user || j.force).map(({ storyId, idx, kind, force, user }) => ({ storyId, idx, kind, force, user })),
  );
}
/** Mở app: làm tiếp các chương người dùng đã xếp. */
export async function restoreEdits() {
  const jobs = await kvGet<Job[]>('ed:queue', []);
  if (jobs.length) enqueue(jobs);
}
export interface JobState extends Job {
  progress: number;
  label: string;
}

export const queue = signal<Job[]>([]);
/** Các chương đang biên tập (tối đa MAX_PARALLEL cùng lúc). */
export const active = signal<JobState[]>([]);
export const current = computed<JobState | null>(() => active.value[0] ?? null);
/** số chương chạy cùng lúc: Gemini 2 lệnh; HachimiMT theo cấu hình máy (`mtParallel`: 1–3 luồng) */
export const maxParallel = () => (translating() ? 2 : mtParallel());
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
  for (const j of fresh) if (!editStats.value[j.storyId]) bumpStat(j.storyId, {});
  queue.value = front ? [...fresh, ...queue.value] : [...queue.value, ...fresh];
  persist();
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
/** Menu Tải xuống → "Dừng tất cả biên tập": bỏ mọi chương đang chờ và dừng chương đang chạy (bấm Tải xuống ở trang truyện để làm tiếp). */
export function stopAllEdits() {
  stopAll();
  persist();
}
/** Bỏ một truyện đã xong khỏi danh sách Tải xuống. */
export function dropEditStat(id: string) {
  const next = { ...editStats.value };
  delete next[id];
  editStats.value = next;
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
  while (workers < maxParallel() && queue.value.length) {
    workers++;
    void work().finally(() => workers--);
  }
}

async function work() {
  const my = cancel;
  while (queue.value.length && !my.cancelled) {
    // ưu tiên truyện chưa có chương nào đang chạy (nhiều luồng thì mỗi luồng một truyện, giống Tải xuống);
    // chương người dùng đang đọc được xếp lên đầu hàng nên vẫn làm trước; chương của truyện còn đang tải / phân tích Names thì chờ
    const busy = new Set(active.value.map((a) => a.storyId));
    const first = queue.value.findIndex((j) => !held(j));
    if (first < 0) return; // mọi chương đang chờ tải / Names xong: `kickEdits` chạy lại sau
    const free = queue.value.findIndex((j) => !held(j) && !busy.has(j.storyId));
    const pickAt = !queue.value[first].user || free < 0 ? first : free; // chương đang đọc / tự biên tập nền (không phải user) luôn làm trước
    const job = queue.value[pickAt];
    queue.value = queue.value.filter((_, i) => i !== pickAt);
    if (!job.force && (await done(job))) continue;
    const story = await getStory(job.storyId);
    const ch = await getChapter(job.storyId, job.idx);
    if (!story || !ch) continue;
    // chương chưa tải mà trang nguồn đang đòi xác minh: bỏ qua lặng lẽ, vẫn biên tập tiếp các chương đã tải
    if (!job.force && story.kind === 'web' && !ch.hasSource && bgPaused(story.url)) continue;
    setActive(job, { progress: 0, label: `${story.viName || story.name} · ${ch.viTitle || ch.title || ch.number}` });
    const t0 = Date.now();
    try {
      const onP = (p: number) => setActive(job, { progress: p });
      // tên riêng của chương được phân tích trước để convert/biên tập dùng đúng tên
      // bản dịch mà chương đã có bản biên tập: không cần phân tích tên lại (đỡ chờ), dịch luôn
      const skipNer = job.kind !== 'edit' && !!(await getText(story.id, ch.idx, 'edit'));
      if (story.lang === 'zh' && !skipNer) {
        await ensureSource(story, ch, true, false, true).catch(() => {});
        // hàng Names của Tải xuống đang chạy: chờ xong (kết quả LAC lưu trước, tên mới lưu vào từ điển sau; không chờ thì
        // bản biên tập thiếu tên, vd. 齊彧 thành "Đủ úc" thay vì "Tề Úc")
        await nerChain.catch(() => {});
        // đã phân tích (hàng Names của Tải xuống / khi đọc) thì không chạy lại
        if (!(await nerDone(story.id, ch.idx))) {
          const n = await autoNames(story, [ch.idx]);
          if (n) log(`NER +${n}`);
        }
      }
      if (job.kind === 'edit') await editChapter(story, ch, my, log, onP, !!job.force);
      else await translateChapter(story, ch, job.kind.slice(3), my, log, onP);
      doneJob.value = job;
      doneTick.value++;
      const st = statOf(job.storyId);
      bumpStat(job.storyId, { done: st.done + 1, ms: st.ms + (Date.now() - t0) });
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
      lastErrorAt.value = ['quota', 'nokey', 'key', 'busy', 'nomt'].includes(code) ? '' : `${job.storyId}|${job.idx}`;
      lastError.value =
        code === 'nomt' ? t('mtMissing') : code === 'nokey' ? t('geminiNoKey') : code === 'quota' ? t('geminiQuota') : code === 'busy' ? t('geminiBusy') : code === 'safety' ? t('geminiSafety') : msg;
      log(`✗ ${msg}`);
      bumpStat(job.storyId, { failed: statOf(job.storyId).failed + 1 });
      // hết 3 lượt thử lại của chương: hôm nay máy này không tự thử lại nữa (người khác / hôm sau sẽ thử)
      // Gemini quá tải không phải lỗi của chương: không đánh dấu, lần mở sau / bấm "Dịch ngay" sẽ thử lại
      if (!['quota', 'nokey', 'key', 'busy', 'nomt'].includes(code)) markFailed(job);
      if (code === 'quota' || code === 'nokey' || code === 'key' || code === 'busy' || code === 'nomt') {
        queue.value = [];
        return;
      }
    } finally {
      setActive(job, null);
      persist();
    }
  }
}

/** Truyện nhập từ file EPUB/TXT: biên tập cần gói Pro (bản biên tập chỉ lưu trên máy, không lên Drive). */

/**
 * Tự biên tập nền sau khi mở chương idx: chương đang đọc + 2 chương tiếp theo (AUTO_AHEAD), chỉ chương đã tải
 * (chương đang đọc luôn được, trình đọc đang lưu nó). Chương chưa có bản biên tập trên máy thì biên tập (editChapter); kết quả chỉ lưu trên máy.
 * Chỉ chạy một truyện một lúc (mở truyện khác thì bỏ hàng chờ của truyện cũ).
 */
/** Phân tích Names (không biên tập được) xong một lượt: trang truyện / Tải xuống cập nhật số chương. */
export const nerTick = signal(0);
let nerChain: Promise<unknown> = Promise.resolve();
/** Bước biên tập của "Tải xuống" chạy được không: truyện Trung + AI chuyên dụng (bản dịch: thêm API key Gemini). */
export const pipeCanEdit = (story: Story) => canEdit(story) && mtReady.value && (!translating() || settings.value.geminiKeys.some((k) => k.trim()));
/**
 * "Tải xuống" gộp 3 bước: mỗi chương tải xong -> phân tích Names -> biên tập. Chương được xếp biên tập (`user`, lưu trên máy);
 * bước biên tập tự phân tích Names của chương trước (autoNames) để dùng đúng tên. Không biên tập được (chưa có AI chuyên dụng /
 * bản dịch chưa có API key) thì chỉ phân tích Names. Gọi khi chương tải xong (download.ts) và khi bấm Tải xuống với các chương đã có.
 */
/** truyện đã gom một lần các chương cũ chưa phân tích Names / chưa biên tập (mỗi lần mở app) */
const primed = new Set<string>();
export async function afterDownload(storyId: string, idxs: number[]) {
  if (!idxs.length) return;
  const story = await getStory(storyId);
  if (!story || story.lang !== 'zh') return;
  nerBusy.set(storyId, (nerBusy.get(storyId) || 0) + 1); // biên tập của truyện chờ tới khi Names xong
  try {
    const all = await listChapters(storyId);
    await repairNumbers(story, all); // mục lục kiểu "1.齊彧" của bản cũ: nhận lại số chương để biên tập
    const kind: Job['kind'] = translating() ? trKind() : 'edit';
    const canEd = pipeCanEdit(story);
    // giống bấm "Tải xuống" ở trang truyện (cả khi tự tải chương mới): mọi chương đã tải chưa biên tập đều được phân tích Names + biên tập
    const todo = all.filter((c) => c.hasSource && (canEd ? userEditable(c) && !(kind === 'edit' && c.edited) : true));
    const want = new Set(idxs);
    let names = all.filter((c) => want.has(c.idx));
    if (!primed.has(storyId)) {
      primed.add(storyId);
      const extra: number[] = [];
      for (const c of todo) if (!want.has(c.idx) && !(await nerDone(storyId, c.idx))) extra.push(c.idx);
      if (extra.length) names = all.filter((c) => want.has(c.idx) || extra.includes(c.idx));
    }
    // phân tích Names chạy trước, riêng một hàng (nhanh, vài giây mỗi chương); bước biên tập (chậm hơn) dùng lại kết quả
    nerChain = nerChain
      .then(() => autoNames(story, names.map((c) => c.idx)))
      .then(
        () => void nerTick.value++,
        () => {},
      );
    if (canEd) {
      const jobs = todo
        .map((c): Job => ({ storyId, idx: c.idx, kind, user: true }))
        .filter((j) => !failedToday(j));
      enqueue(jobs); // chờ tải xong hết (hoặc hết lượt) + Names xong mới chạy (`held`)
    }
    await nerChain.catch(() => {});
  } finally {
    const n = (nerBusy.get(storyId) || 1) - 1;
    if (n > 0) nerBusy.set(storyId, n);
    else nerBusy.delete(storyId);
    kickEdits();
  }
}

/** số chương sau chương đang đọc được tự biên tập */
const AUTO_AHEAD = 2;

export async function autoQueue(story: Story, idx: number) {
  if (!canEdit(story)) return;
  // bản tiếng Việt luôn cần HachimiMT; bản dịch cần thêm API key Gemini
  if (!mtReady.value || (translating() && !settings.value.geminiKeys.some((k) => k.trim()))) return;
  if (story.lang === 'zh' && !(await dictStore.ready())) return;
  const chs = await listChapters(story.id);
  const kind: Job['kind'] = translating() ? trKind() : 'edit';
  const at = Math.max(0, chs.findIndex((c) => c.idx === idx));
  const jobs: Job[] = [];
  for (const c of chs.slice(at, at + 1 + AUTO_AHEAD)) {
    if (!c.number) continue; // chương không có số (lời cảm tạ, thông báo…): bỏ qua
    if (c.idx !== idx && !c.hasSource) continue; // chương sau chưa tải: không tự tải để biên tập
    if (kind === 'edit' && c.edited) continue;
    const job: Job = { storyId: story.id, idx: c.idx, kind };
    if (failedToday(job)) continue;
    jobs.push(job);
  }
  // một truyện một lúc: giữ việc người dùng tự bấm (force), thay hàng chờ tự động bằng thứ tự mới
  queue.value = queue.value.filter((q) => q.force || q.user);
  enqueue(jobs);
}

