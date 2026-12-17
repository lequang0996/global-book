/**
 * Thay cho src/core/web/webpage.ts trong bộ chạy script: trang có lớp kiểm tra (Cloudflare…) đọc bằng WebView thật của code Android.
 * Việc nền gặp trang đòi xác minh thì dừng (CHALLENGE), không tự nhấp, không lách lớp kiểm tra.
 */
import { host } from './host';

export class NeedAppError extends Error {
  constructor() {
    super('NEED_APP');
  }
}
export class ChallengeError extends Error {
  constructor() {
    super('CHALLENGE');
  }
}
export interface PageOpts {
  ready?: string;
  method?: 'GET' | 'POST';
  form?: Record<string, string>;
  charset?: string;
  interactive?: boolean;
  allow?: string[];
}

let activeGroup = '';
/** việc đang chạy là người dùng đang chờ (được hiện trang xác minh) hay việc nền; entry.ts đặt cho mỗi lần gọi */
let callInteractive = false;
let callGroup = '';
export function setCall(interactive: boolean, group: string) {
  callInteractive = interactive;
  callGroup = group;
}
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
export function cancelPages(_group: string) {}
export function markBackground(_url: string, _on: boolean) {}
export const bgPaused = (_url: string) => false;

export async function loadPage(url: string, o: PageOpts = {}): Promise<{ doc: Document; url: string; closed: boolean }> {
  const interactive = callInteractive && o.interactive !== false;
  const r = JSON.parse(host.page(JSON.stringify({ ...o, url, interactive, group: activeGroup || callGroup })));
  if (r.error) throw new Error(r.error);
  if (r.challenge) throw new ChallengeError();
  return { doc: new DOMParser().parseFromString(r.html || '', 'text/html'), url: r.url || url, closed: !!r.closed };
}
