/**
 * Tự kiểm tra chương mới (gói Pro, chỉ Android): code Android (UpdateWorker.java, WorkManager) kiểm tra mỗi truyện online
 * một lần mỗi ngày vào một thời điểm ngẫu nhiên riêng của truyện, kể cả khi app đã đóng; có chương mới thì tự tải xuống tất cả
 * và báo bằng thông báo. JS chỉ gửi danh sách truyện (link truyện + link các chương đã có, chỉ gửi lại khi số chương đổi).
 * Mục lục mới được nhận vào thư viện ở `ingestStaged` (download.ts).
 */
import { effect } from '@preact/signals';
import { isNative, later } from './platform';
import { isPro } from './settings';
import { stories } from './library';
import { listChapters } from './db';
import { Engine } from './web/site';

let timer: (() => void) | null = null;
let lastKey = '';

async function sync() {
  const on = isPro();
  const web = stories.value.filter((s) => s.kind === 'web' && s.url);
  const key = `${on}|` + web.map((s) => `${s.id}:${s.chapterCount}`).join(',');
  if (key === lastKey) return;
  lastKey = key;
  if (!on) {
    await Engine.updSet({ on: false, stories: [] }).catch(() => {});
    return;
  }
  let known = new Map<string, number>();
  try {
    const st = (await Engine.updState()).state as { stories: { id: string; count: number }[] };
    known = new Map(st.stories.map((x) => [x.id, x.count]));
  } catch {
    /* lần đầu */
  }
  const list: Record<string, unknown>[] = [];
  for (const s of web) {
    const o: Record<string, unknown> = { id: s.id, url: s.url, title: s.viName || s.name };
    if (known.get(s.id) !== s.chapterCount) {
      const chs = await listChapters(s.id);
      o.urls = chs.map((c) => c.url || '');
      o.count = chs.length;
    }
    list.push(o);
  }
  await Engine.updSet({ on: true, stories: list }).catch(() => {});
}

/** Bắt đầu theo dõi: đổi gói / thêm, xoá truyện / số chương đổi thì gửi lại danh sách (gộp trong 5 giây). */
export function initAutoUpdates() {
  if (!isNative) return;
  effect(() => {
    void stories.value;
    void isPro();
    timer?.();
    timer = later(() => {
      timer = null;
      void sync();
    }, 5000);
  });
}
