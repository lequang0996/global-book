/**
 * Đọc một trang nguồn bằng HTTP thường (CapacitorHttp trên Android, proxy dev trên web) cho trang không có lớp kiểm tra.
 * Hỗ trợ bảng mã cũ (GBK) và form POST.
 */
import { httpRequest } from '../http';
import { parseHtml } from './jieqi';

export interface DocOpts {
  charset?: string;
  /** form POST, giá trị đã mã hoá sẵn (encodeURIComponent / gbkEncode) */
  form?: Record<string, string>;
  referer?: string;
}

export async function fetchDoc(url: string, o: DocOpts = {}): Promise<{ doc: Document; url: string }> {
  const headers: Record<string, string> = { Referer: o.referer || new URL(url).origin + '/' };
  let body: string | undefined;
  if (o.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = Object.entries(o.form)
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
  }
  const r = await httpRequest(url, { method: o.form ? 'POST' : 'GET', headers, body, charset: o.charset, timeoutMs: 30000 });
  if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
  return { doc: parseHtml(r.body), url: r.url || url };
}
