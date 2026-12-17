/**
 * Việc nền khi app không ở trên màn hình (Android): đang biên tập thì bật dịch vụ nền `WorkService`
 * (foreground service loại dataSync + thông báo "Đang biên tập…") và giữ ưu tiên tiến trình WebView,
 * để hệ thống (đặc biệt HyperOS/MIUI) không đóng băng app giữa chừng. Hết việc thì tắt.
 * Tải chương không còn ở đây: hàng tải chạy trong code Android (Downloader.java) và tự bật / tắt dịch vụ.
 */
import { effect } from '@preact/signals';
import { t } from '../i18n';
import { isNative, later } from './platform';
import { active, queue } from './queue';
import { nerActiveCount } from './nerJobs';
import { ReaderAudio } from './tts';

let lastText = '';
let on = false;
let offCancel: (() => void) | null = null;

export function initBackgroundWork() {
  if (!isNative) return;
  effect(() => {
    const ed = active.value.length + queue.value.length;
    const ner = nerActiveCount();
    const busy = ed > 0 || ner > 0;
    const text = [ed ? t('bgEdit', { n: ed }) : '', ner ? t('bgNer', { n: ner }) : ''].filter(Boolean).join(' · ');
    offCancel?.();
    offCancel = null;
    if (busy === on && text === lastText) return;
    if (!busy) {
      // hết việc: chờ vài giây mới tắt (giữa hai chương / hai việc không bật tắt dịch vụ liên tục)
      offCancel = later(() => {
        offCancel = null;
        if (!on) return;
        on = false;
        lastText = '';
        void ReaderAudio.work({ on: false, owner: 'edit' }).catch(() => {});
        void ReaderAudio.keepAlive({ on: false }).catch(() => {});
      }, 8000);
      return;
    }
    const was = on;
    on = true;
    lastText = text;
    void ReaderAudio.work({ on: true, owner: 'edit', title: t('bgTitle'), text }).catch(() => {});
    if (!was) void ReaderAudio.keepAlive({ on: true }).catch(() => {});
  });
}
