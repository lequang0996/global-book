/**
 * Kim cương: điểm danh mỗi ngày +1; điểm danh đủ 30 ngày liên tiếp được thưởng ngẫu nhiên 1–100 rồi bắt đầu chu kỳ mới
 * (lỡ một ngày thì chuỗi tính lại từ đầu). Xem quảng cáo tặng thưởng +5 (ads.ts).
 */
import { settings, patchSettings } from './settings';
import { todayKey } from './platform';
import { rewardsAllowed } from './guard';

export const CHECKIN_CYCLE = 30;
export const CHECKIN_REWARD = 1;

function yesterday() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return todayKey(d);
}

export const checkedInToday = () => settings.value.checkinDay === todayKey();

/** Chuỗi hiện tại (đã tính lỡ ngày). */
export function streak(): number {
  const s = settings.value;
  if (s.checkinDay === todayKey() || s.checkinDay === yesterday()) return s.checkinStreak;
  return 0;
}

export function checkIn(): { gained: number; bonus: number } | 'blocked' | null {
  if (checkedInToday()) return null;
  if (!rewardsAllowed()) return 'blocked'; // thiết bị bị can thiệp: tạm dừng kim cương thưởng
  const s = settings.value;
  let n = (s.checkinDay === yesterday() ? s.checkinStreak : 0) + 1;
  let bonus = 0;
  if (n >= CHECKIN_CYCLE) {
    bonus = 1 + Math.floor(Math.random() * 100);
    n = 0;
  }
  patchSettings({ stones: s.stones + CHECKIN_REWARD + bonus, checkinDay: todayKey(), checkinStreak: n });
  return { gained: CHECKIN_REWARD, bonus };
}

/** Giá mở khoá một lần các tính năng Pro (xuất EPUB, xuất danh sách tên) bằng kim cương. */
export const UNLOCK_COST = 500;

export function spendStones(n: number): boolean {
  const s = settings.value;
  if (s.stones < n) return false;
  patchSettings({ stones: s.stones - n });
  return true;
}
