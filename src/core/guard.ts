/**
 * Cầu nối tới GuardPlugin.java (chỉ Android):
 *  - guardSeal/guardOpen: mã hoá bằng khoá trong Android Keystore (ví kim cương, wallet.ts)
 *  - checkIntegrity: root / hook / gỡ lỗi / app nhân bản / app bị sửa rồi ký lại -> tạm dừng nhận kim cương thưởng
 *    (bản APK thử quảng cáo test chỉ ghi nhận, không chặn, để thử trên máy ảo đã root)
 *  - verifiedSubs: gói đăng ký có chữ ký hợp lệ của Google Play (PLAY_LICENSE_KEY); null = chưa cấu hình / không kiểm tra được
 *  - useSecureScreen: chặn chụp / quay màn hình khi đang mở (đếm số chỗ đang yêu cầu)
 */
import { registerPlugin } from '@capacitor/core';
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { isNative } from './platform';
import { ADS_TEST } from './env';

interface GuardApi {
  seal(o: { text: string }): Promise<{ data: string }>;
  open(o: { data: string }): Promise<{ text: string }>;
  setSecure(o: { on: boolean }): Promise<void>;
  integrity(): Promise<{ ok: boolean; reasons: string[]; certCheck: boolean }>;
  subs(): Promise<{ configured: boolean; products?: string[] }>;
}
const Guard = registerPlugin<GuardApi>('Guard');

export async function guardSeal(text: string): Promise<string> {
  return (await Guard.seal({ text })).data;
}
export async function guardOpen(data: string): Promise<string> {
  return (await Guard.open({ data })).text;
}

/** null = chưa kiểm tra xong. */
export const integrity = signal<{ ok: boolean; reasons: string[] } | null>(isNative ? null : { ok: true, reasons: [] });

export async function checkIntegrity(): Promise<void> {
  if (!isNative) return;
  try {
    const r = await Guard.integrity();
    integrity.value = { ok: r.ok, reasons: r.reasons || [] };
  } catch {
    integrity.value = { ok: true, reasons: [] }; // bản cũ chưa có plugin: không chặn
  }
}

/** Được nhận kim cương thưởng (điểm danh, quảng cáo) không. */
export function rewardsAllowed(): boolean {
  if (ADS_TEST) return true;
  const v = integrity.value;
  return !v || v.ok;
}

export async function verifiedSubs(): Promise<string[] | null> {
  if (!isNative) return null;
  try {
    const r = await Guard.subs();
    return r.configured ? r.products || [] : null;
  } catch {
    return null;
  }
}

let secureCount = 0;
function setSecure(on: boolean) {
  // bản APK thử: không chặn chụp / quay màn hình (để quay video, chụp ảnh kiểm tra)
  if (isNative && !ADS_TEST) void Guard.setSecure({ on }).catch(() => {});
}
/** Chặn chụp / quay màn hình trong lúc component đang hiện. */
export function useSecureScreen(active = true) {
  useEffect(() => {
    if (!active) return;
    if (secureCount++ === 0) setSecure(true);
    return () => {
      if (--secureCount === 0) setSecure(false);
    };
  }, [active]);
}
