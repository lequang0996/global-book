/**
 * Hằng số build. Địa chỉ máy chủ trung gian (Google Apps Script) được "niêm phong" lúc build
 * bởi scripts/seal.mjs (XOR với khoá ngẫu nhiên + base64), không bao giờ nằm dạng chữ thường trong mã nguồn.
 * Link Google Drive KHÔNG có trong ứng dụng: chúng chỉ nằm trong Script Properties của Apps Script.
 */
const SEALED = import.meta.env.VITE_GB_SEALED || '';
/** Chỉ khi chạy `npm run dev`: dùng proxy giả lập trong scripts/dev-proxy.mjs (không có trong bản build). */
export const DEV_PROXY = import.meta.env.DEV && import.meta.env.VITE_GB_DEV_PROXY === '1';

function unseal(s: string): { url: string; token: string } {
  try {
    const [k, d] = s.split('.');
    if (!k || !d) return { url: '', token: '' };
    const key = Uint8Array.from(atob(k), (c) => c.charCodeAt(0));
    const data = Uint8Array.from(atob(d), (c) => c.charCodeAt(0));
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) out[i] = data[i] ^ key[(i * 7 + 3) % key.length];
    const obj = JSON.parse(new TextDecoder().decode(out));
    return { url: String(obj.u || ''), token: String(obj.t || '') };
  } catch {
    return { url: '', token: '' };
  }
}

let cache: { url: string; token: string } | null = null;
export function proxyInfo(): { url: string; token: string } {
  if (!cache) cache = DEV_PROXY && !SEALED ? { url: '/__gb', token: 'dev' } : unseal(SEALED);
  return cache;
}
export const hasProxy = (): boolean => !!proxyInfo().url;

/** Bản APK dùng ID quảng cáo test của Google; bản AAB dùng ID thật lấy từ GitHub Secrets. */
export const ADS_TEST = import.meta.env.VITE_ADS_TEST !== '0';

const TEST_IDS = {
  banner: 'ca-app-pub-3940256099942544/9214589741',
  appOpen: 'ca-app-pub-3940256099942544/9257395921',
  rewarded: 'ca-app-pub-3940256099942544/5224354917',
  interstitial: 'ca-app-pub-3940256099942544/1033173712',
};

export const AD_IDS = ADS_TEST
  ? TEST_IDS
  : {
      banner: import.meta.env.VITE_ADMOB_BANNER || TEST_IDS.banner,
      appOpen: import.meta.env.VITE_ADMOB_APP_OPEN || TEST_IDS.appOpen,
      rewarded: import.meta.env.VITE_ADMOB_REWARDED || TEST_IDS.rewarded,
      interstitial: import.meta.env.VITE_ADMOB_INTERSTITIAL || TEST_IDS.interstitial,
    };

export const APP_VERSION = import.meta.env.VITE_APP_VERSION || '1.0.0';
export const SUPPORT_EMAIL = '17eathday@gmail.com';
export const PLAY_LISTING_URL = 'https://play.google.com/store/apps/details?id=com.fws.globalbook';
export const DEVELOPER_URL = 'https://play.google.com/store/apps/developer?id=FWs+Studio';
export const GEMINI_KEY_URL = 'https://aistudio.google.com/apikey';
export const PLAY_PRODUCTS = {
  plus: { id: 'premium_plus', plan: 'monthly' },
  pro: { id: 'premium_pro', plan: 'monthly' },
};
/** Gói mua một lần (sản phẩm trong ứng dụng, không tiêu hao): Ultimate. */
export const PLAY_ONCE = { ultimate: { id: 'premium_ultimate' } };
