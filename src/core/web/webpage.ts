/**
 * Đọc trang bằng WebView thật trên Android (plugin WebPage, android/.../WebPagePlugin.java) cho trang có lớp kiểm tra
 * Cloudflare. WebView chạy ẩn; khi trang đòi xác minh thì hiện lên để người dùng tự xác minh, xong tự ẩn.
 * Trên web (dev) không có WebView: báo lỗi NEED_APP.
 */
import { registerPlugin } from '@capacitor/core';
import { isNative } from '../platform';
import { t } from '../../i18n';

interface WebPagePlugin {
  load(o: {
    url: string;
    ready?: string;
    method?: 'GET' | 'POST';
    form?: Record<string, string>;
    charset?: string;
    hint?: string;
    close?: string;
    timeout?: number;
    quietTimeout?: number;
    interactive?: boolean;
    background?: boolean;
    group?: string;
  }): Promise<{ html: string; url: string; shown: boolean; closed: boolean; challenge?: boolean }>;
  cancel(o: { group: string }): Promise<void>;
}
const WebPage = registerPlugin<WebPagePlugin>('WebPage');

export class NeedAppError extends Error {
  constructor() {
    super(t('onlineNeedApp'));
  }
}

export interface PageOpts {
  /** CSS: trang coi là tải xong khi có phần tử này */
  ready?: string;
  method?: 'GET' | 'POST';
  form?: Record<string, string>;
  charset?: string;
  /** false: việc chạy nền (tải chương, biên tập, phân tích tên) -> không hiện trang xác minh, gặp thì báo lỗi */
  interactive?: boolean;
  /** tên miền bên thứ ba được phép tải (mặc định WebView ẩn chặn hết tài nguyên ngoài trang, gồm quảng cáo) */
  allow?: string[];
}

/**
 * Chương đang được lấy cho việc nền (tự biên tập, tải chương, phân tích tên chương sau): WebView chỉ mở từng trang một,
 * việc nền xếp sau mọi trang người dùng đang chờ (duyệt nguồn, tìm kiếm, mở truyện, đọc chương).
 */
const bgUrls = new Map<string, number>();

/**
 * Nhóm của các trang người dùng đang chờ ('detail': chi tiết truyện, 'search': tìm kiếm). Mở truyện khác / tìm từ khoá khác
 * thì trang cũ cùng nhóm (đang chờ hoặc đang mở) bị bỏ, không chạy tiếp. Nhóm chỉ gắn vào loadPage gọi đồng bộ trong fn.
 */
let activeGroup = '';
export function grouped<T>(group: string, fn: () => T): T {
  const prev = activeGroup;
  activeGroup = group;
  try {
    return fn();
  } finally {
    activeGroup = prev;
  }
}
export const currentGroup = () => activeGroup;
/** Bỏ mọi trang của nhóm (vd. đóng bảng chi tiết truyện). */
export function cancelPages(group: string) {
  if (!isNative) return;
  void WebPage.cancel({ group }).catch(() => {});
  // lời gọi đang chờ trong bộ chạy script của code Android (web/site.ts)
  void registerPlugin<{ cancel(o: { group: string }): Promise<void> }>('Engine').cancel({ group }).catch(() => {});
}
/** chương này đang được lấy cho việc nền (biên tập / phân tích tên), không phải người dùng đang chờ */
export const isBackground = (url: string) => bgUrls.has(url);
export function markBackground(url: string, on: boolean) {
  const n = (bgUrls.get(url) || 0) + (on ? 1 : -1);
  if (n > 0) bgUrls.set(url, n);
  else bgUrls.delete(url);
}

/** Trang đòi xác minh mà đang chạy nền (hoặc người dùng vừa bấm Đóng): tạm dừng việc nền với trang đó. */
export class ChallengeError extends Error {
  constructor() {
    super(t('onlineVerifyLater'));
  }
}
const PAUSE_MS = 10 * 60_000;
const pausedUntil = new Map<string, number>(); // host -> thời điểm được thử lại việc nền

/** Bộ chạy của code Android báo việc nền gặp trang xác minh: tạm dừng việc nền với trang đó. */
export function notePaused(url: string) {
  try {
    pausedUntil.set(new URL(url).host, Date.now() + PAUSE_MS);
  } catch {
    /* link hỏng */
  }
}

/** Việc nền với trang này đang tạm dừng (vừa gặp xác minh). */
export const bgPaused = (url: string) => {
  try {
    return (pausedUntil.get(new URL(url).host) || 0) > Date.now();
  } catch {
    return false;
  }
};

export async function loadPage(url: string, o: PageOpts = {}): Promise<{ doc: Document; url: string; closed: boolean }> {
  const group = activeGroup;
  if (!isNative) {
    // chỉ bản web dev: kiểm thử adapter bằng HTML thật đưa vào qua window.__gbPageStub(url, opts) -> html
    const stub = import.meta.env.DEV ? (window as any).__gbPageStub : undefined;
    if (stub) return { doc: new DOMParser().parseFromString(await stub(url, o), 'text/html'), url, closed: false };
    throw new NeedAppError();
  }
  const host = new URL(url).host;
  const interactive = o.interactive !== false;
  if (!interactive && (pausedUntil.get(host) || 0) > Date.now()) throw new ChallengeError();
  if (group) await WebPage.cancel({ group }).catch(() => {}); // trang cũ cùng nhóm: bỏ
  const req = { ...o, interactive, background: bgUrls.has(url), group, url, hint: t('onlineVerifyHint'), close: t('close') };
  let r = await WebPage.load(req);
  // trang gửi form phải xác minh mới vào được: xác minh xong trang tải lại không kèm form (ra trống) -> gửi lại một lần
  if (!r.challenge && r.shown && !r.closed && o.method === 'POST') r = await WebPage.load(req);
  // gặp xác minh khi chạy nền, hoặc người dùng không xác minh mà bấm Đóng -> 10 phút không chạy nền với trang này
  if (r.challenge || r.closed) pausedUntil.set(host, Date.now() + PAUSE_MS);
  else if (r.shown) pausedUntil.delete(host);
  if (r.challenge) throw new ChallengeError();
  return { doc: new DOMParser().parseFromString(r.html || '', 'text/html'), url: r.url || url, closed: r.closed };
}
