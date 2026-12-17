/** Thay cho src/core/http.ts trong bộ chạy script: mạng của code Android (đồng bộ). */
import { host } from './host';

export interface HttpOpts {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  charset?: string;
}
export interface HttpResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  url: string;
}
export class HttpError extends Error {
  constructor(public status: number, message: string, public body = '') {
    super(message);
  }
}

export async function httpRequest(url: string, opts: HttpOpts = {}): Promise<HttpResult> {
  const r = JSON.parse(host.http(JSON.stringify({ url, ...opts })));
  if (r.error) throw new Error(r.error);
  return r as HttpResult;
}
export async function httpText(url: string, opts: HttpOpts = {}): Promise<string> {
  const r = await httpRequest(url, opts);
  if (r.status >= 400) throw new HttpError(r.status, `HTTP ${r.status}`, r.body);
  return r.body;
}
export async function httpJson<T = any>(url: string, opts: HttpOpts = {}): Promise<T> {
  const t = await httpText(url, opts);
  try {
    return JSON.parse(t) as T;
  } catch {
    throw new HttpError(0, 'Invalid JSON', t.slice(0, 300));
  }
}
