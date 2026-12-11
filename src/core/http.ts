/**
 * HTTP: trong app Android dùng CapacitorHttp (native, không bị CORS); trên trình duyệt dùng fetch.
 */
import { CapacitorHttp } from '@capacitor/core';
import { isNative } from './platform';
import { DEV_PROXY } from './env';

/**
 * Bản web khi dev: đi qua proxy của vite để tránh CORS với nguồn truyện online (http và https).
 * Trình duyệt tự bỏ các header bị cấm (Cookie, Referer, Origin, User-Agent) nên chúng được gửi dưới tên x-gb-h-*,
 * proxy đặt lại đúng tên; Set-Cookie của trang nguồn được trả về qua x-gb-set-cookie.
 */
const viaDev = (url: string) => DEV_PROXY && /^https?:\/\//.test(url) && !/googleapis\.com/.test(url);
const FORBIDDEN = /^(cookie|referer|origin|user-agent|host|connection|content-length|accept-encoding|x-requested-with)$/i;

export interface HttpOpts {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** bảng mã của trang (vd. 'gbk'); 'auto' = theo thẻ meta charset của trang; mặc định UTF-8 */
  charset?: string;
}

export interface HttpResult {
  status: number;
  /** Tên header viết thường; nhiều giá trị (vd. set-cookie) nối bằng ", ". */
  headers: Record<string, string>;
  body: string;
  url: string;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public body = '') {
    super(message);
  }
}

const UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

/** CapacitorHttp trả dữ liệu nhị phân dạng base64. */
function b64Bytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function decodeBytes(b: Uint8Array, charset: string): string {
  if (charset === 'auto') {
    const head = new TextDecoder().decode(b.subarray(0, 2048));
    charset = /<meta[^>]+charset=["']?\s*([\w-]+)/i.exec(head)?.[1] || 'utf-8';
  }
  try {
    return new TextDecoder(charset).decode(b);
  } catch {
    return new TextDecoder().decode(b);
  }
}

/**
 * Android (HttpURLConnection) không tự đi theo chuyển hướng đổi giao thức (vd. https://www.ptwxz.com -> http://www.piaotia.com):
 * tự đi theo tối đa 5 lần, nâng http lên https.
 */
async function nativeRequest(url: string, method: string, timeout: number, hasUA: boolean, opts: HttpOpts, hops: number): Promise<HttpResult> {
  const r = await CapacitorHttp.request({
    url,
    method,
    headers: { ...(hasUA ? {} : { 'User-Agent': UA }), ...(opts.headers || {}) },
    data: opts.body,
    responseType: opts.charset ? 'arraybuffer' : 'text',
    connectTimeout: timeout,
    readTimeout: timeout,
  });
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers || {})) if (k && k !== 'null') headers[k.toLowerCase()] = String(v);
  if (r.status >= 300 && r.status < 400 && headers.location && hops < 5) {
    const next = new URL(headers.location, r.url || url).toString().replace(/^http:/i, 'https:');
    const keep = r.status === 307 || r.status === 308;
    return nativeRequest(next, keep ? method : 'GET', timeout, hasUA, keep ? opts : { ...opts, body: undefined }, hops + 1);
  }
  const body = opts.charset
    ? decodeBytes(typeof r.data === 'string' ? b64Bytes(r.data) : new Uint8Array(r.data || new ArrayBuffer(0)), opts.charset)
    : typeof r.data === 'string'
      ? r.data
      : r.data == null
        ? ''
        : JSON.stringify(r.data);
  return { status: r.status, headers, body, url: r.url || url };
}

/** Gửi request, không ném lỗi theo mã HTTP (chỉ ném khi mất kết nối / quá thời gian). */
export async function httpRequest(url: string, opts: HttpOpts = {}): Promise<HttpResult> {
  const method = opts.method || 'GET';
  const timeout = opts.timeoutMs ?? 30000;
  const hasUA = Object.keys(opts.headers || {}).some((k) => k.toLowerCase() === 'user-agent');
  if (isNative) return nativeRequest(url, method, timeout, hasUA, opts, 0);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const dev = viaDev(url);
    const h: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers || {})) {
      if (!FORBIDDEN.test(k)) h[k] = v;
      else if (dev) h[`x-gb-h-${k.toLowerCase()}`] = v;
    }
    const r = await fetch(dev ? `/__gb/fetch?u=${encodeURIComponent(url)}` : url, { method, headers: h, body: opts.body, signal: ctl.signal, redirect: 'follow' });
    const body = opts.charset ? decodeBytes(new Uint8Array(await r.arrayBuffer()), opts.charset) : await r.text();
    const headers: Record<string, string> = {};
    r.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
    if (headers['x-gb-set-cookie']) headers['set-cookie'] = headers['x-gb-set-cookie'];
    return { status: r.status, headers, body, url: headers['x-gb-url'] || url };
  } finally {
    clearTimeout(timer);
  }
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
