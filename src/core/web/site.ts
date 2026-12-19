/**
 * Lối vào adapter của trang truyện cho phần còn lại của app.
 * Android: mọi lời gọi lấy dữ liệu (duyệt, tìm kiếm, chi tiết, mục lục, chương) chạy trong bộ chạy script của code Android
 * (EnginePlugin + ScriptEngine, QuickJS, giống vBook), không chạy trong WebView của giao diện — WebView của giao diện bị Chromium
 * kìm hẹn giờ / mạng khi app ở nền, còn bộ chạy của code Android thì không. Các trường đồng bộ (id, nhãn, bookId…) vẫn lấy từ adapter
 * trong JS (hàm thuần, không gọi mạng).
 * Web (dev): gọi thẳng adapter.
 */
import { registerPlugin } from '@capacitor/core';
import { isNative } from '../platform';
import { t } from '../../i18n';
import { HttpError } from '../http';
import { siteFor as localSite, webBookKey, type SiteAdapter } from './sites';
import { ChallengeError, NeedAppError, currentGroup, isBackground, notePaused } from './webpage';

export { webBookKey };
export type { SiteAdapter, SiteItem, SiteDetail, SiteTab } from './sites';

interface EngineCall {
  call(o: { req: string }): Promise<{ res: string }>;
  cancel(o: { group: string }): Promise<void>;
}
export const Engine = registerPlugin<EngineCall & Record<string, any>>('Engine');

function toError(code: string, url: string, interactive: boolean): Error {
  if (code === 'CHALLENGE' || code === 'NO_UI') {
    if (!interactive) notePaused(url);
    return new ChallengeError();
  }
  if (code === 'NEED_APP') return new NeedAppError();
  if (code === 'UNSUPPORTED_URL') return new Error(t('unsupportedUrl'));
  const m = /^HTTP (\d+)/.exec(code);
  if (m) return new HttpError(Number(m[1]), '');
  return new Error(code);
}

async function call<T>(method: string, url: string, args: unknown[] = [], interactive = true): Promise<T> {
  const group = currentGroup();
  if (group) await Engine.cancel({ group }).catch(() => {}); // trang cũ cùng nhóm (mở truyện khác, tìm từ khoá khác): bỏ
  let res: string;
  try {
    // việc nền chạy ở luồng riêng của bộ chạy (không chiếm luồng của việc người dùng đang chờ: mở chi tiết truyện, đọc chương)
    const bg = method === 'status' || (method === 'chapter' && isBackground(url));
    ({ res } = await Engine.call({ req: JSON.stringify({ method, url, args, interactive, group, bg }) }));
  } catch (e) {
    throw new Error(String((e as Error)?.message || e));
  }
  const r = JSON.parse(res) as { ok: boolean; value?: T; error?: string };
  if (r.ok) return r.value as T;
  throw toError(r.error || 'ERROR', url, interactive);
}

const proxies = new Map<string, SiteAdapter>();

function proxy(a: SiteAdapter): SiteAdapter {
  let p = proxies.get(a.id);
  if (p) return p;
  p = {
    id: a.id,
    label: a.label,
    match: a.match,
    dlDelay: a.dlDelay,
    noSearch: a.noSearch,
    bookId: a.bookId,
    tabs: () => call('tabs', homeOf(a)),
    genres: () => call('genres', homeOf(a)),
    list: (input, page) => call('list', homeOf(a), [input, page]),
    search: (query, page) => call('search', homeOf(a), [query, page]),
    detail: (url) => call('detail', url),
    book: (url) => call('book', url),
    toc: (url) => call('toc', url),
    intro: (url) => call('intro', url),
    // việc nền của thư viện: không hiện trang xác minh
    status: (url) => call('status', url, [], false),
    chapter: (url, title, strip, interactive) => {
      // dòng rác bỏ ngay khi đọc trang: hàm lọc không gửi qua cầu nối được, nên gửi các mẫu chữ (appConfig.stripLines)
      const lines = (strip as any).__lines as string[] | undefined;
      return call<string[]>('chapter', url, [title, lines || []], !!interactive);
    },
  };
  proxies.set(a.id, p);
  return p;
}

/** link đại diện của adapter, để bộ chạy chọn đúng adapter (match) */
const homes = new Map<string, string>();
export function rememberHome(url: string) {
  const a = localSite(url);
  if (a && !homes.has(a.id)) homes.set(a.id, url);
}
function homeOf(a: SiteAdapter): string {
  return homes.get(a.id) || '';
}

/** Bộ lấy dữ liệu cho link (trang chủ hay trang truyện) này, nếu app hỗ trợ trang đó. */
export function siteFor(url: string): SiteAdapter | undefined {
  const a = localSite(url);
  if (!a || !isNative) return a;
  rememberHome(url.trim());
  return proxy(a);
}

/** Hàm lọc dòng rác kèm các mẫu chữ gốc (để gửi sang bộ chạy của code Android). */
export function stripFilter(lines: string[]): (l: string) => boolean {
  const re = new RegExp(lines.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '$^');
  const f = (l: string) => re.test(l);
  (f as any).__lines = lines;
  return f;
}
