/**
 * Việc nền khi app không ở trên màn hình (Android): đang tải chương hoặc biên tập thì bật dịch vụ nền `WorkService`
 * (foreground service loại dataSync + thông báo "Đang tải / biên tập…") và giữ ưu tiên tiến trình WebView,
 * để hệ thống (đặc biệt HyperOS/MIUI) không đóng băng app giữa chừng. Hết việc thì tắt.
 */
import { effect } from '@preact/signals';
import { t } from '../i18n';
import { isNative } from './platform';
import { dlJobs } from './download';
import { active, queue } from './queue';
import { ReaderAudio, ttsState } from './tts';

let lastText = '';
let on = false;

export function initBackgroundWork() {
  if (!isNative) return;
  effect(() => {
    const dl = Object.values(dlJobs.value).filter((j) => j.state === 'running' || j.state === 'queued');
    const ed = active.value.length + queue.value.length;
    const busy = dl.length > 0 || ed > 0;
    const parts: string[] = [];
    if (dl.length) {
      const left = dl.reduce((n, j) => n + Math.max(0, j.total - j.done - j.failed), 0);
      parts.push(t('bgDl', { n: dl.length, c: left }));
    }
    if (ed) parts.push(t('bgEdit', { n: ed }));
    const text = parts.join(' · ');
    if (busy === on && text === lastText) return;
    const was = on;
    on = busy;
    lastText = text;
    if (busy) void ReaderAudio.work({ on: true, title: t('bgTitle'), text }).catch(() => {});
    else if (was) void ReaderAudio.work({ on: false }).catch(() => {});
    if (busy !== was && ttsState.peek() === 'stopped') void ReaderAudio.keepAlive({ on: busy }).catch(() => {});
  });
}
