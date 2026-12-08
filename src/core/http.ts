/**
 * HTTP: trong app Android dùng CapacitorHttp (native, không bị CORS); trên trình duyệt dùng fetch.
 */
import { CapacitorHttp } from '@capacitor/core';
import { isNative } from './platform';
import { DEV_PROXY } from './env';

/** Bản web khi dev: đi qua proxy của vite để tránh CORS với nguồn truyện online. */
const viaDev = (url: string) => (DEV_PROXY && /^https:\/\//.test(url) && !/googleapis\.com/.test(url) ? `/__gb/fetch?u=${encodeURIComponent(url)}` : url);

export interface HttpOpts {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public body = '') {
    super(message);
  }
}

const UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export async function httpText(url: string, opts: HttpOpts = {}): Promise<string> {
  const method = opts.method || 'GET';
  const timeout = opts.timeoutMs ?? 30000;
  if (isNative) {
    const r = await CapacitorHttp.request({
      url,
      method,
      headers: { 'User-Agent': UA, ...(opts.headers || {}) },
      data: opts.body,
      responseType: 'text',
      connectTimeout: timeout,
      readTimeout: timeout,
    });
    const body = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
    if (r.status >= 400) throw new HttpError(r.status, `HTTP ${r.status}`, body);
    return body;
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(viaDev(url), { method, headers: opts.headers, body: opts.body, signal: ctl.signal, redirect: 'follow' });
    const body = await r.text();
    if (!r.ok) throw new HttpError(r.status, `HTTP ${r.status}`, body);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

export async function httpJson<T = any>(url: string, opts: HttpOpts = {}): Promise<T> {
  const t = await httpText(url, opts);
  try {
    return JSON.parse(t) as T;
  } catch {
    throw new HttpError(0, 'Invalid JSON', t.slice(0, 300));
  }
}
