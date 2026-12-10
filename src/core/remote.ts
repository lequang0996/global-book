/**
 * Kết nối kho dùng chung trên Google Drive thông qua máy chủ trung gian Google Apps Script
 * (server/apps-script/Code.gs). Ứng dụng KHÔNG biết link/ID thư mục Drive: chúng nằm trong
 * Script Properties của Apps Script. Ứng dụng chỉ biết địa chỉ Apps Script (đã niêm phong lúc build).
 *
 * Các thao tác: manifest (danh sách file từ điển/NER/cấu hình), config, configAppend,
 * findStory, getChapter, putChapter.
 */
import { httpJson } from './http';
import { proxyInfo, hasProxy, DEV_PROXY } from './env';
import { safeName } from './text';
import type { Story } from './db';

export interface RemoteFile {
  name: string;
  id: string;
  size: number;
  updated: string;
}
export interface Manifest {
  dicts: RemoteFile[];
  ner: RemoteFile[];
  config: RemoteFile[];
}

export class RemoteError extends Error {}

async function call<T>(action: string, payload: Record<string, unknown> = {}, timeoutMs = 60000): Promise<T> {
  if (!hasProxy()) throw new RemoteError('NO_PROXY');
  const { url, token } = proxyInfo();
  const res = await httpJson<{ ok: boolean; data?: T; error?: string }>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ t: token, a: action, ...payload }),
    timeoutMs,
  });
  if (!res.ok) throw new RemoteError(res.error || 'REMOTE_ERROR');
  return res.data as T;
}

export const remote = {
  available: hasProxy,
  manifest: () => call<Manifest>('manifest'),
  config: () => call<{ files: Record<string, string>; version: string }>('config'),
  configAppend: (file: string, entries: object[]) => call<{ added: number }>('configAppend', { file, entries }),
  /** source: nguồn của truyện (sto9, 69shuba…; rỗng = truyện nhập từ file) -> mỗi nguồn một file EPUB riêng trên Drive */
  findStory: (folder: string, key: string, source = '') =>
    call<{ folder: string | null; chapters: string[] }>('findStory', { folder, key, source }),
  getChapter: (folder: string, key: string, number: string, source = '') =>
    call<{ name: string; text: string; sig?: string } | null>('getChapter', { folder, key, number, source }),
  /** sig: dấu vân tay nguyên văn (srcsig.ts) để kiểm tra cùng nội dung */
  putChapter: (folder: string, key: string, number: string, title: string, text: string, sig = '', source = '') =>
    call<{ name: string }>('putChapter', { folder, key, number, title, text, sig, source }),
  /** Góp ý: Apps Script gửi email đến chủ ứng dụng (ảnh: base64 JPEG) */
  feedback: (p: { text: string; contact: string; dev: string; meta: string; images: { name: string; data: string }[] }) =>
    call<{ sent: boolean }>('feedback', p, 120000),
};

/** Đường dẫn tải trực tiếp file công khai trên Drive (dùng cho file từ điển/model lớn). */
export const driveDownloadUrl = (id: string) =>
  DEV_PROXY ? `/__gb/dl?id=${encodeURIComponent(id)}` : `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;

/** Tên thư mục truyện trên Drive: truyện Trung "Tên Trung - Tên Việt", truyện Việt "Tên". */
export function storyFolder(s: Pick<Story, 'name' | 'viName' | 'lang'>): string {
  if (s.lang === 'zh' && s.viName && s.viName !== s.name) return safeName(`${s.name} - ${s.viName}`);
  return safeName(s.name);
}
/** Khoá ổn định để tìm thư mục đã có (tên gốc). */
export const storyKey = (s: Pick<Story, 'name'>) => safeName(s.name);
