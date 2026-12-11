/**
 * Nguồn đọc online = trang web người dùng thêm bằng link (vd. https://sto9.com/). Ban đầu rỗng. Danh sách lưu trên máy
 * (IndexedDB, khoá `online:sources`). Chỉ thêm được trang app có bộ lấy dữ liệu (src/core/web/sites.ts).
 */
import { signal } from '@preact/signals';
import { kvGet, kvSet } from '../db';
import { httpRequest } from '../http';
import { siteFor } from './sites';

export interface WebSource {
  id: string; // tên miền
  url: string; // trang chủ
  name: string; // tiêu đề trang (nguyên văn)
  icon: string;
}

const KEY = 'online:sources';
export const webSources = signal<WebSource[]>([]);

let loaded: Promise<void> | null = null;
export function loadSources(): Promise<void> {
  if (!loaded) loaded = kvGet<WebSource[]>(KEY, []).then((list) => void (webSources.value = list));
  return loaded;
}

/** Tên miền (viết thường, bỏ www./m.) */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^(www|m)\./, '');
  } catch {
    return '';
  }
}

/** Chuẩn hoá link người dùng nhập: thêm https:// nếu thiếu. */
export function normalizeLink(link: string): string {
  const v = link.trim();
  if (!v) return '';
  try {
    return new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).toString();
  } catch {
    return '';
  }
}

export class SourceError extends Error {}

export async function addSource(link: string): Promise<WebSource> {
  await loadSources();
  const url = normalizeLink(link);
  const id = hostOf(url);
  if (!url || !id) throw new SourceError('BAD_URL');
  if (!siteFor(url)) throw new SourceError('UNSUPPORTED');
  const known = webSources.value.find((s) => s.id === id);
  if (known) return known;
  const home = new URL('/', url).toString();
  let name = id;
  let icon = '';
  try {
    const r = await httpRequest(home, { timeoutMs: 20000, charset: 'auto' }); // trang cũ mã GBK (piaotia, kanunu8)
    if (r.status >= 300) throw new Error(String(r.status)); // vd. trang kiểm tra Cloudflare, chuyển hướng không đi theo được: giữ tên miền
    const doc = new DOMParser().parseFromString(r.body, 'text/html');
    // tiêu đề trang: bỏ phần khẩu hiệu sau dấu phân cách
    name = (doc.querySelector('meta[property="og:site_name"]')?.getAttribute('content') || doc.title || id).split(/\s?[-|_–—]\s|[|_]|(?<=[\u4e00-\u9fff])-(?=[\u4e00-\u9fff])/)[0].trim() || id;
    const ic = doc.querySelector('link[rel~="icon"], link[rel="apple-touch-icon"]')?.getAttribute('href');
    icon = new URL(ic || '/favicon.ico', r.url || home).toString().replace(/^http:/i, 'https:');
  } catch {
    icon = new URL('/favicon.ico', home).toString(); // vẫn thêm được, chỉ thiếu tên
  }
  const src: WebSource = { id, url: home, name, icon };
  webSources.value = [...webSources.value, src];
  await kvSet(KEY, webSources.value);
  return src;
}

export async function removeSource(id: string) {
  webSources.value = webSources.value.filter((s) => s.id !== id);
  await kvSet(KEY, webSources.value);
}
