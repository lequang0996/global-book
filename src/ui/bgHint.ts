/**
 * Máy Xiaomi / Redmi / POCO (HyperOS, MIUI) đóng băng app chạy nền khá mạnh. Lần đầu nghe / tải / biên tập cả truyện
 * thì giải thích và mở trang cài đặt pin của app để người dùng tự chọn "Không hạn chế" (chỉ hỏi một lần).
 */
import { t } from '../i18n';
import { isNative } from '../core/platform';
import { ReaderAudio } from '../core/tts';
import { confirmBox } from './kit';

const KEY = 'gb.bgHint';

export async function bgHint() {
  if (!isNative) return;
  try {
    if (localStorage.getItem(KEY)) return;
    const info = await ReaderAudio.deviceInfo();
    if (!info.xiaomi) return;
    localStorage.setItem(KEY, '1');
    if (await confirmBox(t('bgHintText'), { okText: t('bgHintOk') })) await ReaderAudio.openBatterySettings();
  } catch {
    /* bỏ qua */
  }
}

export function openBattery() {
  void ReaderAudio.openBatterySettings().catch(() => {});
}
