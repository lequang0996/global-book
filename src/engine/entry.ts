/**
 * Bộ chạy script của app (giống vBook: script của từng trang chạy trong QuickJS của code Android, không qua WebView,
 * nên tải / kiểm tra chương mới vẫn chạy khi app ở nền và tắt màn hình).
 * Gói các SiteAdapter trong src/core/web/ kèm DOM thay thế (linkedom) và URL (core-js); mạng / chờ / WebView là hàm của code Android.
 * Dựng bằng scripts/build-engine.mjs -> android/app/src/main/assets/engine.js.
 * Gọi: GB.run(id, json) với json = { method, url, args, interactive, group } -> __host.done(id, { ok, value } | { ok: false, error }).
 */
import './polyfill';
import { host } from './host';
import { setCall } from './webpage';
import { siteFor } from '../core/web/sites';

interface Req {
  method: string;
  url: string;
  args?: unknown[];
  interactive?: boolean;
  group?: string;
}

async function exec(r: Req): Promise<unknown> {
  const site = siteFor(r.url);
  if (!site) throw new Error('UNSUPPORTED_URL');
  const a = r.args || [];
  switch (r.method) {
    case 'info':
      return { id: site.id, label: site.label, noSearch: !!site.noSearch, dlDelay: site.dlDelay || null, bookId: site.bookId(r.url) };
    case 'tabs':
      return site.tabs();
    case 'genres':
      return site.genres();
    case 'list':
      return site.list(String(a[0]), Number(a[1]) || 1);
    case 'search':
      return site.search(String(a[0]), Number(a[1]) || 1);
    case 'detail':
      return site.detail(r.url);
    case 'book':
      return site.book(r.url);
    case 'toc':
      return site.toc(r.url);
    case 'intro':
      return site.intro(r.url);
    case 'status':
      return site.status ? site.status(r.url) : '';
    case 'chapter': {
      const strip = (a[1] as string[]) || [];
      const re = new RegExp(strip.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '$^');
      return site.chapter(r.url, String(a[0] || ''), (l) => re.test(l), !!r.interactive);
    }
    default:
      throw new Error('BAD_METHOD');
  }
}

(globalThis as any).GB = {
  run(id: number, json: string) {
    let r: Req;
    try {
      r = JSON.parse(json);
    } catch {
      host.done(id, JSON.stringify({ ok: false, error: 'BAD_REQUEST' }));
      return;
    }
    setCall(!!r.interactive, r.group || '');
    exec(r).then(
      (value) => host.done(id, JSON.stringify({ ok: true, value })),
      (e) => host.done(id, JSON.stringify({ ok: false, error: String((e && (e as Error).message) || e) })),
    );
  },
};
