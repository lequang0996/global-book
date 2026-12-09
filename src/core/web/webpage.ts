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
  }): Promise<{ html: string; url: string; shown: boolean; closed: boolean }>;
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
}

export async function loadPage(url: string, o: PageOpts = {}): Promise<{ doc: Document; url: string; closed: boolean }> {
  if (!isNative) throw new NeedAppError();
  const r = await WebPage.load({ ...o, url, hint: t('onlineVerifyHint'), close: t('close') });
  return { doc: new DOMParser().parseFromString(r.html || '', 'text/html'), url: r.url || url, closed: r.closed };
}
