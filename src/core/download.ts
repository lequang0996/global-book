/**
 * Tải nguyên văn chương (truyện online) để đọc offline / xuất EPUB / phân tích tên — chỉ khi người dùng bấm "Tải xuống".
 * Hàng tải theo truyện: gói miễn phí / Plus tải 1 truyện một lúc (truyện khác chờ), Pro 3 truyện cùng lúc.
 * Mỗi truyện 1 luồng, 1 chương mỗi 3–5 giây (ngẫu nhiên); chương lỗi thử lại một lượt ở cuối, vẫn lỗi thì bỏ qua.
 * Lượt tải mỗi ngày: miễn phí 100 chương, Plus 250, Pro không giới hạn; Free/Plus mua thêm 1 kim cương = 1 chương
 * (lượt mua giữ tới khi dùng hết). Hết lượt thì các truyện tạm dừng, mua thêm / sang ngày mới thì tải tiếp.
 * Danh sách truyện đang tải lưu trên máy (kv `dl:queue`), mở lại app thì tải tiếp.
 *
 * Android (như vBook): hàng tải chạy hẳn trong code Android (Downloader.java, bộ chạy script QuickJS) nên vẫn tải khi app ở nền,
 * tắt màn hình hay giao diện bị đóng; chương tải xong để ở thư mục chờ, JS nhận vào thư viện (`ingestStaged`) khi chạy
 * (có chương mới, mở lại app, mở một chương). JS chỉ gửi lượt tải còn lại / số truyện cùng lúc (`dlConfig`) và hiện tiến độ.
 * Bản web (dev) vẫn tải bằng vòng lặp JS bên dưới.
 */
import { signal } from '@preact/signals';
import { getStory, kvGet, kvSet, listChapters, putChapters, putText, type Chapter, type Story } from './db';
import { ensureSource, stories, cleanRaw, addTocItems } from './library';
import { ChallengeError } from './web/webpage';
import { siteFor, Engine } from './web/site';
import { settings, patchSettings, isPro, isPremium } from './settings';
import { todayKey, sleep, isNative, later } from './platform';
import { appConfig } from './config';
import { t } from '../i18n';
import { spendStones } from './stones';
import { afterDownload, setDlBusy, kickEdits } from './queue';

export type DlState = 'queued' | 'running' | 'limit' | 'done' | 'stopped' | 'paused';
export interface DlJob {
  storyId: string;
  total: number;
  done: number;
  failed: number;
  state: DlState;
  /** lúc thêm vào hàng (thứ tự chờ) */
  at: number;
  /** lượt chạy hiện tại: bắt đầu lúc nào, khi đó đã xong bao nhiêu chương (để đo tốc độ thật) */
  runAt?: number;
  runDone?: number;
  /** số chương còn chờ (Android) */
  left?: number;
  /** trang đòi xác minh: tạm nghỉ tới lúc này (Android) */
  pauseUntil?: number;
}

/** Tiến độ theo truyện. */
export const dlJobs = signal<Record<string, DlJob>>({});
/** Chương vừa tải xong trong phiên (để danh sách chương cập nhật ngay). */
export const dlDone = signal<Record<string, Set<number>>>({});

/** Số chương được tải mỗi ngày theo gói. */
export const DL_LIMIT = { free: 100, plus: 250, pro: Infinity } as const;
/** Số truyện tải cùng lúc theo gói. */
export const dlParallel = () => (isPro() ? 3 : 1);

const pending = new Map<string, Chapter[]>();
const retry = new Map<string, Chapter[]>();
const storyOf = new Map<string, Story>();
const cancelled = new Set<string>();
const active = new Set<string>(); // `${storyId}|${idx}` đang tải
const running = new Set<string>(); // truyện đang chạy
const DELAY: [number, number] = [3000, 5000]; // mọi nguồn: 1 chương mỗi 3–5 giây (ngẫu nhiên), adapter có thể đặt riêng (dlDelay)

const delayOf = (story: Story): [number, number] => (story.kind === 'web' ? siteFor(story.url)?.dlDelay : undefined) || DELAY;
/** Khoảng chờ trước chương tiếp theo: ngẫu nhiên trong khoảng của trang nguồn, mặc định 3–5 s. */
export function chapterDelay(story: Story): number {
  const d = delayOf(story);
  return Math.round(d[0] + Math.random() * (d[1] - d[0]));
}
/**
 * Ước lượng thời gian còn lại (ms) của một truyện trong hàng tải: số chương còn lại × thời gian mỗi chương.
 * Đã tải ≥ 3 chương trong lượt này thì dùng tốc độ đo được (gồm cả thời gian lấy trang), chưa thì lấy khoảng chờ trung bình + 2 giây.
 * Truyện đang chờ: cộng thêm thời gian còn lại của các truyện chạy trước nó không tính (chỉ ước lượng phần của nó).
 */
export function dlEta(j: DlJob): number | null {
  const left = Math.max(0, j.total - j.done);
  if (!left || (j.state !== 'running' && j.state !== 'queued')) return null;
  const story = storyOf.get(j.storyId);
  const d = story ? delayOf(story) : DELAY;
  let per = (d[0] + d[1]) / 2 + 2000;
  const n = j.done - (j.runDone ?? j.done);
  if (j.state === 'running' && j.runAt && n >= 3) per = (Date.now() - j.runAt) / n;
  return left * per;
}

/** Nhịp tải để hiện cho người dùng ("3–5" giây). */
export function chapterPace(story: Story): string {
  const d = delayOf(story);
  return `${d[0] / 1000}–${d[1] / 1000}`;
}

// ---------------------------------------------------------------- lượt tải
/** Lượt tải hôm nay: used/max theo gói, bonus = lượt đã mua còn lại, left = còn tải được (Infinity với Pro). */
export function dlQuota(): { used: number; max: number; bonus: number; left: number } {
  const s = settings.value;
  const max = DL_LIMIT[isPro() ? 'pro' : isPremium() ? 'plus' : 'free'];
  const used = s.dlDay === todayKey() ? s.dlCount : 0;
  const bonus = s.dlBonus || 0;
  return { used, max, bonus, left: Math.max(0, max - used) + bonus };
}

/** Trừ một lượt sau khi tải xong một chương (hết lượt trong ngày thì trừ lượt đã mua). */
function consume() {
  if (isPro()) return;
  const { used, max, bonus } = dlQuota();
  if (used < max) patchSettings({ dlDay: todayKey(), dlCount: used + 1 });
  else patchSettings({ dlBonus: Math.max(0, bonus - 1) });
}

/** Mua thêm n lượt tải (1 kim cương / chương). */
export function buyDownloads(n: number): boolean {
  if (n <= 0 || !spendStones(n)) return false;
  patchSettings({ dlBonus: (settings.value.dlBonus || 0) + n });
  pump();
  return true;
}

/** Truyện của một mục trong hàng tải (tên, ảnh bìa cho màn Tải xuống). */
export const dlStory = (id: string): Story | undefined => storyOf.get(id);

/** Số chương còn chờ tải của mọi truyện (để gợi ý mua đủ). */
export function dlWaiting(): number {
  let n = 0;
  if (isNative) {
    for (const j of Object.values(dlJobs.value)) if (j.state !== 'done' && j.state !== 'stopped') n += j.left || 0;
    return n;
  }
  for (const [id, j] of Object.entries(dlJobs.value))
    if (j.state !== 'done' && j.state !== 'stopped') n += (pending.get(id)?.length || 0) + (retry.get(id)?.length || 0);
  return n;
}

// ---------------------------------------------------------------- trạng thái
function setJob(id: string, j: DlJob | null) {
  const next = { ...dlJobs.value };
  if (j) next[id] = j;
  else delete next[id];
  dlJobs.value = next;
  kickEdits();
}

/** Android: truyện vừa bấm tải, code Android chưa nhận danh sách chương */
const adding = new Set<string>();
/** Android: đã đọc trạng thái hàng tải của code Android chưa (mở app) */
let nativeKnown = !isNative;
/**
 * Truyện còn đang tải (đang chạy / chờ lượt / tạm nghỉ vì xác minh): biên tập của "Tải xuống" chờ tới khi tải xong hết
 * hoặc hết lượt tải theo gói (`limit`) (chủ app chốt: tải + Names xong hết rồi mới biên tập).
 */
export function dlBusy(id: string): boolean {
  if (!nativeKnown || adding.has(id)) return true;
  const s = dlJobs.value[id]?.state;
  return s === 'running' || s === 'queued' || s === 'paused';
}
setDlBusy(dlBusy);
const patchJob = (id: string, p: Partial<DlJob>) => {
  const j = dlJobs.value[id];
  if (j) setJob(id, { ...j, ...p });
};

function persist() {
  const ids = Object.values(dlJobs.value)
    .filter((j) => j.state !== 'done' && j.state !== 'stopped')
    .sort((a, b) => a.at - b.at)
    .map((j) => j.storyId);
  void kvSet('dl:queue', ids);
}

export function isDownloaded(c: Chapter) {
  return c.hasSource || !!dlDone.value[c.storyId]?.has(c.idx);
}

export function isQueued(storyId: string, idx: number) {
  return !!pending.get(storyId)?.some((c) => c.idx === idx) || active.has(`${storyId}|${idx}`);
}

/**
 * Thêm chương vào hàng tải của truyện (bỏ qua chương đã có). Trả về số chương thêm vào
 * và truyện có phải chờ không (đủ số truyện đang tải theo gói / hết lượt).
 */
export function downloadChapters(story: Story, chapters: Chapter[]): { added: number; waiting: boolean } {
  if (story.kind !== 'web') return { added: 0, waiting: false };
  if (isNative) return nativeAdd(story, chapters);
  const want = chapters.filter((c) => !isDownloaded(c) && c.url && !isQueued(story.id, c.idx));
  if (!want.length) return { added: 0, waiting: false };
  storyOf.set(story.id, story);
  cancelled.delete(story.id);
  const job = dlJobs.value[story.id];
  pending.set(story.id, [...(pending.get(story.id) || []), ...want]);
  if (job && (job.state === 'running' || job.state === 'queued' || job.state === 'limit')) {
    setJob(story.id, { ...job, total: job.total + want.length });
  } else {
    setJob(story.id, { storyId: story.id, total: want.length, done: 0, failed: 0, state: 'queued', at: Date.now() });
  }
  pump();
  persist();
  return { added: want.length, waiting: dlJobs.value[story.id]?.state !== 'running' };
}

/** Dừng và bỏ truyện khỏi hàng tải. */
export function cancelDownload(storyId: string) {
  if (isNative) {
    void Engine.dlCancel({ id: storyId }).catch(() => {});
    setJob(storyId, null);
    return;
  }
  pending.delete(storyId);
  retry.delete(storyId);
  if (running.has(storyId)) cancelled.add(storyId);
  else setJob(storyId, null);
  persist();
  pump();
}

/** Bỏ các truyện đã tải xong / đã dừng khỏi danh sách. */
export function clearFinished() {
  if (isNative) void Engine.dlClearFinished().catch(() => {});
  const next = { ...dlJobs.value };
  for (const [id, j] of Object.entries(next)) if (j.state === 'done' || j.state === 'stopped') delete next[id];
  dlJobs.value = next;
}

/** Chạy các truyện đang chờ khi còn chỗ (theo gói) và còn lượt. */
export function pump() {
  if (isNative) {
    sendConfig();
    return;
  }
  const jobs = Object.values(dlJobs.value).sort((a, b) => a.at - b.at);
  if (dlQuota().left <= 0) {
    // hết lượt: mọi truyện chưa xong đứng ở trạng thái "hết lượt"
    for (const j of jobs) if (j.state === 'queued') patchJob(j.storyId, { state: 'limit' });
    return;
  }
  for (const j of jobs) {
    if ((j.state !== 'queued' && j.state !== 'limit') || running.has(j.storyId)) continue;
    if (running.size >= dlParallel()) {
      if (j.state === 'limit') patchJob(j.storyId, { state: 'queued' });
      continue;
    }
    void run(j.storyId);
  }
}

async function fetchOne(story: Story, ch: Chapter): Promise<boolean> {
  const key = `${story.id}|${ch.idx}`;
  active.add(key);
  try {
    return (await ensureSource(story, ch, true, false, true)).length > 0;
  } catch (e) {
    if (e instanceof ChallengeError) throw e; // trang đòi xác minh: dừng lượt tải của truyện này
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

async function run(id: string) {
  const story = storyOf.get(id);
  if (!story || running.has(id)) return;
  running.add(id);
  patchJob(id, { state: 'running', runAt: Date.now(), runDone: dlJobs.value[id]?.done ?? 0 });
  let end: DlState = 'done';
  try {
    for (const second of [false, true]) {
      const list = second ? retry : pending;
      for (;;) {
        if (cancelled.has(id)) break;
        if (dlQuota().left <= 0) {
          end = 'limit';
          break;
        }
        const ch = list.get(id)?.shift();
        if (!ch) break;
        const ok = await fetchOne(story, ch);
        const j = dlJobs.value[id];
        if (ok) {
          consume();
          markDone(id, ch.idx);
          void afterDownload(id, [ch.idx]); // tải xong -> phân tích Names -> biên tập
          if (j) patchJob(id, second ? { failed: Math.max(0, j.failed - 1) } : { done: j.done + 1 });
        } else if (!second) {
          // lỗi: thử lại một lượt sau khi tải hết các chương khác
          retry.set(id, [...(retry.get(id) || []), ch]);
          if (j) patchJob(id, { done: j.done + 1, failed: j.failed + 1 });
        }
        await sleep(chapterDelay(story));
      }
      if (end === 'limit' || cancelled.has(id)) break;
    }
  } catch {
    // trang đòi xác minh (69shuba, twkan): dừng truyện này; người dùng mở chương để xác minh rồi bấm Tải xuống lại
    end = 'stopped';
    const left = (pending.get(id)?.length || 0) + (retry.get(id)?.length || 0);
    const j = dlJobs.value[id];
    if (j) patchJob(id, { failed: j.failed + left });
    pending.delete(id);
    retry.delete(id);
  } finally {
    running.delete(id);
  }
  if (cancelled.has(id)) {
    cancelled.delete(id);
    setJob(id, null);
  } else {
    if (end === 'done') {
      pending.delete(id);
      retry.delete(id);
    }
    patchJob(id, { state: end });
  }
  persist();
  pump();
}

/** Mở app: tải tiếp các truyện còn trong hàng (đã lưu trên máy). */
export async function restoreDownloads() {
  if (isNative) return initNative();
  const ids = await kvGet<string[]>('dl:queue', []);
  for (const id of ids) {
    const story = await getStory(id);
    if (story) downloadChapters(story, await listChapters(id));
  }
}

// đổi gói (vd. lên Pro giữa chừng): tính lại số truyện tải cùng lúc và lượt tải
let lastTier = '';
settings.subscribe((s) => {
  if (s.tier === lastTier) return;
  lastTier = s.tier;
  queueMicrotask(pump);
});

// sang ngày mới thì lượt tải được làm mới: thử chạy lại các truyện đang hết lượt
setInterval(() => {
  if (Object.values(dlJobs.value).some((j) => j.state === 'limit')) pump();
}, 60_000);

// ---------------------------------------------------------------- Android: hàng tải của code Android
let sentBudget = NaN;
let sentParallel = 0;
let sentStrip = '';
/** Gửi lượt tải còn lại (-1: không giới hạn), số truyện cùng lúc, dòng rác bỏ ngay khi đọc trang. */
function sendConfig(force = false) {
  const left = dlQuota().left;
  const budget = left === Infinity ? -1 : Math.max(0, left);
  const parallel = dlParallel();
  const strip = JSON.stringify(appConfig.value.stripLines);
  if (!force && budget === sentBudget && parallel === sentParallel && strip === sentStrip) return;
  sentBudget = budget;
  sentParallel = parallel;
  const o: Record<string, unknown> = { budget, parallel };
  if (force || strip !== sentStrip) o.strip = appConfig.value.stripLines;
  sentStrip = strip;
  void Engine.dlConfig(o).catch(() => {});
}

interface NativeJob extends DlJob {
  title: string;
}
function applyState(st: { jobs?: NativeJob[] } | undefined) {
  if (!st?.jobs) return;
  const next: Record<string, DlJob> = {};
  for (const j of st.jobs) {
    if (!storyOf.has(j.storyId)) {
      const s = stories.value.find((x) => x.id === j.storyId);
      if (s) storyOf.set(j.storyId, s);
    }
    next[j.storyId] = {
      storyId: j.storyId,
      total: j.total,
      done: j.done,
      failed: j.failed,
      state: j.state,
      at: j.at,
      runAt: j.runAt || undefined,
      runDone: j.runDone,
      left: j.left,
      pauseUntil: j.pauseUntil || undefined,
    };
  }
  const prev = dlJobs.value;
  dlJobs.value = next;
  kickEdits();
  // có chương mới tải xong: nhận vào thư viện (gộp nhiều sự kiện thành một lần)
  const grew = Object.values(next).some((j) => j.done !== prev[j.storyId]?.done || j.failed !== prev[j.storyId]?.failed);
  if (grew) scheduleIngest();
}

function nativeAdd(story: Story, chapters: Chapter[]): { added: number; waiting: boolean } {
  const want = chapters.filter((c) => !isDownloaded(c) && c.url);
  if (!want.length) return { added: 0, waiting: false };
  storyOf.set(story.id, story);
  sendConfig();
  const runningN = Object.values(dlJobs.value).filter((j) => j.state === 'running' && j.storyId !== story.id).length;
  adding.add(story.id);
  void (async () => {
    // chương đã tải xong nhưng chưa nhận vào thư viện: nhận trước để không tải lại
    await ingestStaged();
    const have = new Set((await listChapters(story.id)).filter((c) => c.hasSource).map((c) => c.idx));
    const items = want.filter((c) => !have.has(c.idx)).map((c) => ({ i: c.idx, u: c.url!, t: c.title }));
    if (!items.length) return;
    const r = await Engine.dlAdd({ id: story.id, title: story.viName || story.name, delay: delayOf(story), items });
    adding.delete(story.id);
    applyState(r?.state);
  })()
    .catch(() => {})
    .finally(() => {
      adding.delete(story.id);
      kickEdits();
    });
  return { added: want.length, waiting: runningN >= dlParallel() || dlQuota().left <= 0 };
}

let ingestTimer: (() => void) | null = null;
function scheduleIngest() {
  if (ingestTimer) return;
  ingestTimer = later(() => {
    ingestTimer = null;
    void ingestStaged();
  }, 1500);
}

let ingesting: Promise<void> | null = null;
/** Nhận các chương (và mục lục mới) mà code Android đã tải vào thư viện. */
export function ingestStaged(): Promise<void> {
  if (!isNative) return Promise.resolve();
  return (ingesting ??= doIngest().finally(() => (ingesting = null)));
}

interface StagedCh {
  key: string;
  s: string;
  i: number;
  u?: string;
  l: string[];
}
interface StagedToc {
  key: string;
  s: string;
  items: { i: number; u: string; t: string }[];
}

async function doIngest() {
  const MAX = 40;
  for (let round = 0; round < 1000; round++) {
    let r: { items: StagedCh[]; toc: StagedToc[] };
    try {
      r = await Engine.takeStaged({ max: MAX });
    } catch {
      return;
    }
    const keys: string[] = [];
    // mục lục mới (tự kiểm tra chương mới, gói Pro): thêm chương vào truyện, rồi tải tất cả chương chưa có
    for (const x of r.toc || []) {
      keys.push(x.key);
      const story = await getStory(x.s);
      if (!story) continue;
      try {
        const added = await addTocItems(story, x.items.map((it) => ({ u: it.u, t: it.t })));
        if (added.length) downloadChapters(story, await listChapters(story.id));
      } catch {
        /* chương sẽ có ở lần kiểm tra kế */
      }
    }
    const byStory = new Map<string, StagedCh[]>();
    for (const x of r.items || []) {
      keys.push(x.key);
      const l = byStory.get(x.s) || [];
      l.push(x);
      byStory.set(x.s, l);
    }
    for (const [sid, list] of byStory) {
      const story = await getStory(sid);
      if (!story) continue; // truyện đã xoá
      const chs = await listChapters(sid);
      const byUrl = new Map(chs.map((c) => [c.url, c] as const));
      const changed: Chapter[] = [];
      for (const x of list) {
        const ch = x.u ? byUrl.get(x.u) : chs[x.i];
        if (!ch || ch.hasSource) continue;
        const lines = cleanRaw(x.l || []);
        if (!lines.length) continue;
        await putText(sid, ch.idx, 'src', lines);
        ch.hasSource = true;
        changed.push(ch);
        markDone(sid, ch.idx);
        consume();
      }
      if (changed.length) {
        await putChapters(changed);
        void afterDownload(sid, changed.map((c) => c.idx)); // tải xong -> phân tích Names -> biên tập
      }
    }
    if (keys.length) await Engine.ackStaged({ keys }).catch(() => {});
    sendConfig();
    if ((r.items || []).length < MAX) break;
  }
}

let nativeReady = false;
async function initNative() {
  if (nativeReady) return;
  nativeReady = true;
  void Engine.setStrings({
    verifyHint: t('onlineVerifyHint'),
    close: t('close'),
    dlNotifTitle: t('dlNotifTitle'),
    dlNotifText: t('dlNotifText'),
    updChannel: t('updChannel'),
    updNotifText: t('updNotifText'),
  }).catch(() => {});
  void Engine.addListener('dl', (st: any) => applyState(st));
  sendConfig(true);
  try {
    applyState((await Engine.dlState()).state);
  } catch {
    /* plugin chưa sẵn sàng */
  }
  nativeKnown = true;
  kickEdits();
  await ingestStaged();
  // hàng tải của bản cũ (JS, kv dl:queue): chuyển sang hàng tải của code Android
  const ids = await kvGet<string[]>('dl:queue', []);
  if (ids.length) {
    for (const id of ids) {
      const story = await getStory(id);
      if (story) downloadChapters(story, await listChapters(id));
    }
    await kvSet('dl:queue', []);
  }
  // quay lại app: nhận các chương đã tải khi app ở nền
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      void ingestStaged();
      void Engine.dlState().then((r: any) => applyState(r.state)).catch(() => {});
    }
  });
}
