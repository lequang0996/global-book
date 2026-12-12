/**
 * Kết nối kho dùng chung trên Google Drive thông qua máy chủ trung gian Google Apps Script
 * (server/apps-script/Code.gs). Ứng dụng KHÔNG biết link/ID thư mục Drive: chúng nằm trong
 * Script Properties của Apps Script. Ứng dụng chỉ biết địa chỉ Apps Script (đã niêm phong lúc build).
 *
 * Các thao tác: manifest (danh sách file từ điển/NER/cấu hình), config, configAppend, feedback.
 * Truyện / bản biên tập KHÔNG được gửi lên Drive: chúng chỉ nằm trên máy người dùng.
 */
import { httpJson } from './http';
import { proxyInfo, hasProxy, DEV_PROXY } from './env';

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
  /** Góp ý: Apps Script gửi email đến chủ ứng dụng (ảnh: base64 JPEG) */
  feedback: (p: { kind?: 'feedback' | 'report'; text: string; contact: string; dev: string; meta: string; images: { name: string; data: string }[] }) =>
    call<{ sent: boolean }>('feedback', p, 120000),
};

/**
 * Kho từ điển cache của CI (chỉ bản APK thử build trên CI, tools/res_mirror.mjs qua adb reverse): máy ảo kiểm tra lấy file
 * ở đây thay vì Drive để không tốn lượt tải của file trên Drive. Không kết nối được (máy thật, BlueStacks) thì tải Drive.
 */
export const dlMirrorUrl = (f: RemoteFile) =>
  import.meta.env.VITE_GB_DL_MIRROR ? `${import.meta.env.VITE_GB_DL_MIRROR}/f?id=${encodeURIComponent(f.id)}&u=${encodeURIComponent(f.updated)}` : '';

/** Đường dẫn tải trực tiếp file công khai trên Drive (dùng cho file từ điển/model lớn). */
export const driveDownloadUrl = (id: string) =>
  DEV_PROXY ? `/__gb/dl?id=${encodeURIComponent(id)}` : `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
