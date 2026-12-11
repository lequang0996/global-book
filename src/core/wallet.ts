/**
 * Bảo vệ "ví" (kim cương, điểm danh, lượt quảng cáo, lượt xuất/tải, gói đang dùng) khi lưu trên máy:
 * các trường này KHÔNG lưu dạng chữ trong Preferences mà gói thành một khối mã hoá AES-GCM (mã hoá + chữ ký: sửa một byte là
 * giải mã thất bại), khoá dẫn xuất từ bí mật của app + mã riêng của máy (tạo ngẫu nhiên lần đầu chạy). Chép file cài đặt sang
 * máy khác, hay sửa số trong file, đều không dùng được: ví bị đưa về mặc định.
 * (Khoá nằm trong app nên đây là lớp chống sửa file thông thường / root đơn giản, không chống được người dịch ngược app.)
 */
import { Preferences } from '@capacitor/preferences';
import type { Settings } from './settings';

export const WALLET_KEYS = [
  'stones',
  'stonesDay',
  'stonesToday',
  'checkinDay',
  'checkinStreak',
  'exportMonth',
  'exportCount',
  'dlDay',
  'dlCount',
  'dlBonus',
  'tier',
  'tierCheckedAt',
] as const satisfies readonly (keyof Settings)[];
export type WalletKey = (typeof WALLET_KEYS)[number];
export type Wallet = Pick<Settings, WalletKey>;

const SECRET = 'gb-wallet-v1|com.fws.globalbook|70863000ef178730e279a4a0c23df097';
const DEV_KEY = 'gb.dev';
/** Đã từng lưu ví dạng mã hoá trên máy này (sau đó gặp số kim cương dạng chữ = bị sửa, không nhận). */
export const WALLET_MARK = 'gb.wv';

let devP: Promise<string> | null = null;
function deviceId(): Promise<string> {
  if (!devP) {
    devP = (async () => {
      const { value } = await Preferences.get({ key: DEV_KEY });
      if (value) return value;
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      await Preferences.set({ key: DEV_KEY, value: id });
      return id;
    })();
  }
  return devP;
}

let keyP: Promise<CryptoKey> | null = null;
function key(): Promise<CryptoKey> {
  if (!keyP) {
    keyP = (async () => {
      const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${SECRET}|${await deviceId()}`));
      return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    })();
  }
  return keyP;
}

const b64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function pickWallet(s: Partial<Settings>): Partial<Wallet> {
  const w: Partial<Wallet> = {};
  for (const k of WALLET_KEYS) if (k in s) (w as Record<string, unknown>)[k] = s[k];
  return w;
}

export function stripWallet<T extends Partial<Settings>>(s: T): T {
  const o = { ...s };
  for (const k of WALLET_KEYS) delete (o as Record<string, unknown>)[k];
  return o;
}

/** Ví -> chuỗi mã hoá (base64: IV 12 byte + bản mã có thẻ xác thực). */
export async function packWallet(s: Settings): Promise<string> {
  const plain = new TextEncoder().encode(JSON.stringify({ v: 1, dev: await deviceId(), w: pickWallet(s) }));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), plain));
  const out = new Uint8Array(12 + enc.length);
  out.set(iv);
  out.set(enc, 12);
  return b64(out);
}

/** Chuỗi mã hoá -> ví; bị sửa / của máy khác -> null. */
export async function unpackWallet(packed: string): Promise<Partial<Wallet> | null> {
  try {
    const u = unb64(packed);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12) }, await key(), u.subarray(12));
    const o = JSON.parse(new TextDecoder().decode(plain));
    if (o?.v !== 1 || o.dev !== (await deviceId()) || typeof o.w !== 'object') return null;
    return pickWallet(o.w);
  } catch {
    return null;
  }
}
