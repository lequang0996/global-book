/**
 * Thống kê đọc (menu thanh trên → "Thống kê", gói Plus / Pro / Ultimate xem được; gói miễn phí vẫn ghi để mua gói là thấy ngay):
 * tổng thời gian đọc + nghe của mỗi truyện và các chương đã đọc. Lưu trên máy (kv `stat:<id>`), không gửi đi đâu.
 *
 * Thời gian: mỗi 30 giây cộng khoảng đã trôi cho truyện đang mở ở trình đọc (app trên màn hình) hoặc đang nghe (cả khi tắt màn hình:
 * JS có thể bị tạm dừng vài phút rồi chạy lại, nên cộng cả khoảng dài, tối đa 15 phút một lần). Cùng lúc đọc và nghe chỉ tính một lần.
 * Chương đã đọc: chương mở ở trình đọc và chương giọng đọc tự sang. Truyện đọc từ bản cũ (chưa có thống kê) tính các chương
 * tới chương đang đọc là đã đọc (một lần, kv `stat:init`).
 */
import { signal, effect } from '@preact/signals';
import { App } from '@capacitor/app';
import { kvGet, kvSet, type Story } from './db';
import { ttsState, ttsSeg, ttsChapter } from './tts';

export interface StoryStat {
  /** tổng thời gian đọc + nghe (ms) */
  ms: number;
  /** idx các chương đã đọc */
  read: number[];
}

const K = (id: string) => `stat:${id}`;
const TICK = 30_000;

/** truyện đang mở ở trình đọc (Reader đặt / bỏ) */
let readingId: string | null = null;
export function setReading(id: string | null) {
  readingId = id;
}

/** tăng mỗi lần thống kê đổi (giao diện đọc lại) */
export const statTick = signal(0);

// ghi lần lượt (tránh hai lần ghi cùng truyện đè nhau)
let chain: Promise<unknown> = Promise.resolve();
function update(id: string, fn: (s: StoryStat) => void): Promise<void> {
  const run = chain.then(async () => {
    const s = await kvGet<StoryStat>(K(id), { ms: 0, read: [] });
    fn(s);
    await kvSet(K(id), s);
    statTick.value++;
  });
  chain = run.catch(() => {});
  return run.catch(() => {});
}

export function getStat(id: string): Promise<StoryStat> {
  return kvGet<StoryStat>(K(id), { ms: 0, read: [] });
}

/** Đánh dấu chương đã đọc. */
export function markRead(id: string, idx: number) {
  void update(id, (s) => {
    if (!s.read.includes(idx)) s.read.push(idx);
  });
}

const storyOf = (key: string | undefined) => (key ? key.split('|')[0] : '');

let started = false;
/** Bắt đầu đếm thời gian (gọi một lần khi mở app). */
export function startStats() {
  if (started) return;
  started = true;
  let fg = true;
  void App.addListener('appStateChange', (s) => (fg = s.isActive)).catch(() => {});
  let last = Date.now();
  let lastWho = '';
  let lastTts = false;
  setInterval(() => {
    const now = Date.now();
    const gap = now - last;
    last = now;
    const tts = ttsState.value === 'playing';
    const who = tts ? storyOf(ttsSeg.value?.key || ttsChapter.value?.key) : fg && document.visibilityState === 'visible' ? readingId || '' : '';
    // chỉ cộng khi cùng một truyện ở đầu và cuối khoảng; nghe nền được tối đa 15 phút một lần (JS bị tạm dừng khi tắt màn hình)
    if (who && who === lastWho) {
      const ms = Math.min(gap, tts && lastTts ? 15 * 60_000 : 2 * TICK);
      if (ms > 0) void update(who, (s) => (s.ms += ms));
    }
    lastWho = who;
    lastTts = tts;
  }, TICK);
  // giọng đọc tự sang chương: chương đó cũng là đã đọc
  effect(() => {
    const c = ttsChapter.value;
    if (!c) return;
    const [sid, sidx] = c.key.split('|');
    if (sid && sidx) markRead(sid, Number(sidx));
  });
}

/** Bản cũ chưa có thống kê: các chương tới chương đang đọc tính là đã đọc (một lần). */
export async function initStats(list: Story[], chapterIdx: (id: string) => Promise<number[]>) {
  if (await kvGet<boolean>('stat:init', false)) return;
  for (const s of list) {
    if (!(s.lastChapter > 0)) continue;
    const cur = await getStat(s.id);
    if (cur.read.length) continue;
    const idxs = (await chapterIdx(s.id)).filter((i) => i <= s.lastChapter);
    await update(s.id, (st) => (st.read = [...new Set([...st.read, ...idxs])]));
  }
  await kvSet('stat:init', true);
}
