import { Capacitor } from '@capacitor/core';

/** true khi chạy trong ứng dụng Android (Capacitor), false khi xem trên trình duyệt (dev / ảnh chụp store). */
export const isNative = Capacitor.isNativePlatform();
export const platform = Capacitor.getPlatform();

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function uid(prefix = ''): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function todayKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
