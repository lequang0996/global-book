import { Capacitor, registerPlugin } from '@capacitor/core';

/** true khi chạy trong ứng dụng Android (Capacitor), false khi xem trên trình duyệt (dev / ảnh chụp store). */
export const isNative = Capacitor.isNativePlatform();
export const platform = Capacitor.getPlatform();

/** Hẹn giờ do code Android giữ (plugin ReaderAudio: Handler.postDelayed). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const ReaderAudioRaw = registerPlugin<any>('ReaderAudio');
const NativeTimer = ReaderAudioRaw as { sleep(o: { ms: number }): Promise<void> };

/**
 * Chờ ms mili giây. Android: dùng hẹn giờ của code Android (giống vBook), vì khi app ở nền và tắt màn hình WebView
 * kìm setTimeout rất mạnh (đo trên Redmi / HyperOS: hẹn 0,3 giây chạy sau 30 giây, vòng tải chương đứng hẳn);
 * lời gọi plugin vẫn trả về bình thường. Web: setTimeout.
 */
export function sleep(ms: number): Promise<void> {
  if (!isNative) return new Promise((r) => setTimeout(r, ms));
  return NativeTimer.sleep({ ms: Math.max(0, Math.round(ms)) }).catch(() => new Promise<void>((r) => setTimeout(r, ms)));
}

/** setTimeout chạy được cả khi app ở nền (Android: hẹn giờ của code Android). Trả về hàm huỷ. */
export function later(fn: () => void, ms: number): () => void {
  let dead = false;
  void sleep(ms).then(() => {
    if (!dead) fn();
  });
  return () => {
    dead = true;
  };
}

export function uid(prefix = ''): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function todayKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
