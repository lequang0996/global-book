/**
 * Google AdMob: biểu ngữ (adaptive, đáy màn hình), quảng cáo mở ứng dụng, quảng cáo tặng thưởng.
 * Luồng xin đồng ý UMP (EEA/UK/Thuỵ Sĩ) chạy TRƯỚC khi khởi tạo AdMob và trước khi tải quảng cáo.
 * Gói Premium: không hiển thị biểu ngữ và quảng cáo mở ứng dụng.
 */
import { signal } from '@preact/signals';
import {
  AdMob, BannerAdPluginEvents, InterstitialAdPluginEvents, BannerAdPosition, BannerAdSize, AppOpenAdPluginEvents, AdmobConsentStatus,
  type AdMobBannerSize,
} from '@capacitor-community/admob';
import { App } from '@capacitor/app';
import { AD_IDS, ADS_TEST } from './env';
import { isNative, todayKey } from './platform';
import { settings, patchSettings, isPremium } from './settings';

/** Plus/Pro tắt toàn bộ quảng cáo (cả bản APK thử, vốn luôn chạy gói Pro). */
const adFree = () => isPremium();
import { ttsState, pause as ttsPause, resume as ttsResume } from './tts';
import { rewardsAllowed } from './guard';

/** Khoảng cách giữa hai lần tải quảng cáo (ms). */
const AD_GAP = 2500;
/** Quảng cáo xen kẽ: mỗi 50 lần chuyển chương trong trình đọc, cách quảng cáo toàn màn hình trước ít nhất 4 phút. */
const INTER_EVERY = 50;
const FULLSCREEN_GAP = 4 * 60_000;
/** Quảng cáo mở app: tối đa 1 lần mỗi 5 phút. */
const APP_OPEN_GAP = 5 * 60_000;
/** Nghe TTS liên tục đủ 1 giờ: tạm dừng giọng đọc, hiện quảng cáo xen kẽ, xem xong đọc tiếp. */
const TTS_AD_EVERY = 60 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const bannerHeight = signal(0);
export const adsReady = signal(false);
export const privacyOptionsRequired = signal(false);
export const MAX_REWARDS_PER_DAY = 10;
export const REWARD_STONES = 5;

let bannerShown = false;
let appOpenLoaded = false;
let suppressAppOpenUntil = 0;

function setBannerVar(h: number) {
  bannerHeight.value = h;
  document.documentElement.style.setProperty('--banner-h', `${h}px`);
}

/** UMP + khởi tạo AdMob. Gọi sau khi người dùng chọn ngôn ngữ lần đầu. */
export async function initAds(): Promise<void> {
  if (!isNative) return;
  try {
    let info = await AdMob.requestConsentInfo();
    if (info.isConsentFormAvailable && info.status === AdmobConsentStatus.REQUIRED) info = await AdMob.showConsentForm();
    privacyOptionsRequired.value = String(info.privacyOptionsRequirementStatus) === 'REQUIRED';
    if (!info.canRequestAds) return;
    await AdMob.initialize({ initializeForTesting: ADS_TEST });
    adsReady.value = true;
    await AdMob.addListener(BannerAdPluginEvents.SizeChanged, (s: AdMobBannerSize) => setBannerVar(s.height || 0));
    await AdMob.addListener(BannerAdPluginEvents.FailedToLoad, () => setBannerVar(0));
    await AdMob.addListener(AppOpenAdPluginEvents.Closed, () => {
      appOpenLoaded = false;
      void showBanner();
      setTimeout(() => void loadAppOpen(), AD_GAP);
    });
    await AdMob.addListener(AppOpenAdPluginEvents.FailedToLoad, () => (appOpenLoaded = false));
    await AdMob.addListener(InterstitialAdPluginEvents.Dismissed, () => {
      interLoaded = false;
      interDone?.();
      setTimeout(() => void loadInterstitial(), AD_GAP);
    });
    await AdMob.addListener(InterstitialAdPluginEvents.FailedToShow, () => interDone?.());
    startTtsAdClock();
    await AdMob.addListener(InterstitialAdPluginEvents.FailedToLoad, () => (interLoaded = false));
    // Quảng cáo tải lần lượt, không bao giờ cùng lúc: mỗi quảng cáo là một WebView vẽ chung luồng GPU với giao diện app,
    // nhiều cái cùng vẽ (thêm video của quảng cáo tặng thưởng) làm driver đồ hoạ của trình giả lập (BlueStacks) sập.
    // Quảng cáo tặng thưởng chỉ tải khi người dùng bấm xem (watchRewarded).
    if (!adFree()) {
      // mở app lạnh: chỉ từ lần mở thứ 2 trở đi; hiện quảng cáo mở app trước, banner sau khi nó đóng
      if (settings.value.launches >= 2 && appOpenDue()) {
        await loadAppOpen();
        if (await showAppOpen()) return void App.addListener('resume', onResume);
      }
      await sleep(AD_GAP);
      await showBanner();
      setTimeout(() => void loadAppOpen(), AD_GAP * 3);
      setTimeout(() => void loadInterstitial(), AD_GAP * 6);
    }
    App.addListener('resume', onResume);
  } catch {
    /* không có quảng cáo vẫn dùng app bình thường */
  }
}

export async function showBanner() {
  if (!adsReady.value || adFree() || bannerShown) return;
  try {
    await AdMob.showBanner({ adId: AD_IDS.banner, adSize: BannerAdSize.ADAPTIVE_BANNER, position: BannerAdPosition.BOTTOM_CENTER, margin: 0, isTesting: ADS_TEST });
    bannerShown = true;
  } catch {
    setBannerVar(0);
  }
}

export async function hideBanner() {
  if (!bannerShown) return;
  try {
    await AdMob.removeBanner();
  } catch {
    /* bỏ qua */
  }
  bannerShown = false;
  setBannerVar(0);
}

async function loadAppOpen() {
  if (!adsReady.value || adFree() || appOpenLoaded) return;
  try {
    await AdMob.loadAppOpen({ adId: AD_IDS.appOpen });
    appOpenLoaded = true;
  } catch {
    appOpenLoaded = false;
  }
}

function appOpenDue(): boolean {
  const now = Date.now();
  return now >= suppressAppOpenUntil && now - (settings.value.lastAppOpen || 0) >= APP_OPEN_GAP && now - (settings.value.lastInter || 0) >= FULLSCREEN_GAP;
}

let interLoaded = false;
async function loadInterstitial() {
  if (!adsReady.value || adFree() || interLoaded) return;
  try {
    await AdMob.prepareInterstitial({ adId: AD_IDS.interstitial, isTesting: ADS_TEST });
    interLoaded = true;
  } catch {
    interLoaded = false;
  }
}

/**
 * Gọi khi người dùng chuyển chương trong trình đọc (nút chương trước/sau, thanh trượt, mục lục; không tính TTS tự sang chương).
 * Đủ 50 lần thì hiện quảng cáo xen kẽ trước khi mở chương mới, nếu: không đang nghe (TTS có đồng hồ 1 giờ riêng), không trong lần mở app đầu tiên,
 * cách quảng cáo xen kẽ / mở app trước ít nhất 4 phút, không ngay sau quảng cáo tặng thưởng. Chưa hiện được thì giữ số đếm.
 */
let interDone: (() => void) | null = null;
/** Hiện quảng cáo xen kẽ và chờ người dùng đóng (hoặc lỗi), tối đa 2 phút. */
async function showInterAndWait(): Promise<void> {
  const closed = new Promise<void>((res) => {
    interDone = () => ((interDone = null), res());
    setTimeout(() => interDone?.(), 120_000);
  });
  try {
    await AdMob.showInterstitial();
    await closed;
  } catch {
    interLoaded = false;
    interDone = null;
  }
}

function fullscreenFree(now: number): boolean {
  const s = settings.value;
  return s.launches >= 2 && now >= suppressAppOpenUntil && now - (s.lastInter || 0) >= FULLSCREEN_GAP && now - (s.lastAppOpen || 0) >= FULLSCREEN_GAP;
}

let ttsListenMs = 0;
/** Chỉ cho kiểm tra tự động (src/testHook.ts): đặt thời gian đã nghe. */
export function setTtsListenForTest(ms: number) {
  ttsListenMs = ms;
}
let ttsAdBusy = false;
/**
 * Đồng hồ nghe: cộng thời gian TTS đang phát. Đủ 1 giờ và app đang mở trên màn hình (không hiện quảng cáo khi app ở nền
 * hay tắt màn hình: chờ người dùng mở lại) thì tạm dừng giọng đọc, hiện quảng cáo xen kẽ, đóng xong đọc tiếp.
 */
function startTtsAdClock() {
  // app thật sự trên màn hình (Activity đang resume). KHÔNG dựa vào document.visibilityState: khi tắt màn hình, code Android
  // báo WebView "đang hiện" vài giây mỗi lần sang chương để JS nạp chương kế -> trước đây có thể dừng giọng đọc để hiện quảng cáo lúc màn hình tắt
  let fg = true;
  void App.addListener('appStateChange', (s) => (fg = s.isActive)).catch(() => {});
  let last = Date.now();
  setInterval(() => {
    const now = Date.now();
    if (ttsState.value === 'playing') ttsListenMs += now - last;
    last = now;
    if (fg && document.visibilityState === 'visible') tryTtsAd();
  }, 10_000);
}

/** Đủ 1 giờ nghe: tạm dừng giọng đọc, hiện xen kẽ, đóng xong đọc tiếp. Trả về true nếu đã hiện. */
function tryTtsAd(): boolean {
  const now = Date.now();
  if (ttsAdBusy || ttsListenMs < TTS_AD_EVERY || ttsState.value !== 'playing' || adFree()) return false;
  if (!adsReady.value || !fullscreenFree(now)) return false;
  if (!interLoaded) return void loadInterstitial(), false;
  ttsAdBusy = true;
  ttsListenMs = 0;
  patchSettings({ lastInter: now });
  ttsPause();
  void showInterAndWait().finally(() => {
    ttsAdBusy = false;
    ttsResume();
  });
  return true;
}

/**
 * Quay lại app: chỉ MỘT quảng cáo toàn màn hình. Đang nghe TTS thì không hiện quảng cáo mở app (không đè lên giọng đọc);
 * nếu đã nghe đủ 1 giờ thì hiện quảng cáo xen kẽ của TTS thay vào.
 */
function onResume() {
  if (ttsState.value === 'playing' || ttsAdBusy) {
    tryTtsAd();
    return;
  }
  void showAppOpen();
}

export async function onChapterChange(listening: boolean): Promise<void> {
  if (!isNative || adFree()) return;
  const s = settings.value;
  const n = (s.interChapters || 0) + 1;
  const now = Date.now();
  const ok = n >= INTER_EVERY && adsReady.value && interLoaded && !listening && !ttsAdBusy && fullscreenFree(now);
  if (!ok) {
    patchSettings({ interChapters: n });
    if (n >= INTER_EVERY && !interLoaded) void loadInterstitial();
    return;
  }
  patchSettings({ interChapters: 0, lastInter: now });
  await showInterAndWait();
}

/** Hiện quảng cáo mở app: tối đa 1 lần / 5 phút, không hiện ngay sau quảng cáo tặng thưởng hay khi đang mua gói. Trả về true nếu đã hiện. */
export async function showAppOpen(): Promise<boolean> {
  if (!adsReady.value || adFree() || !appOpenDue()) return false;
  if (!appOpenLoaded) {
    void loadAppOpen();
    return false;
  }
  try {
    patchSettings({ lastAppOpen: Date.now() });
    await AdMob.showAppOpen();
    return true;
  } catch {
    appOpenLoaded = false;
    return false;
  }
}

export function suppressAppOpen(ms = 60_000) {
  suppressAppOpenUntil = Date.now() + ms;
}

async function prepareRewarded() {
  try {
    await AdMob.prepareRewardVideoAd({ adId: AD_IDS.rewarded, isTesting: ADS_TEST });
  } catch {
    /* thử lại khi người dùng bấm xem */
  }
}

export function rewardsLeftToday(): number {
  const s = settings.value;
  return s.stonesDay === todayKey() ? Math.max(0, MAX_REWARDS_PER_DAY - s.stonesToday) : MAX_REWARDS_PER_DAY;
}

/** Xem quảng cáo tặng thưởng: +5 kim cương, tối đa 10 lần/ngày. */
export async function watchRewarded(): Promise<'ok' | 'limit' | 'unavailable' | 'cancelled' | 'blocked'> {
  if (!rewardsAllowed()) return 'blocked';
  if (rewardsLeftToday() <= 0) return 'limit';
  if (!isNative || !adsReady.value) return 'unavailable';
  suppressAppOpen(5 * 60_000);
  try {
    await prepareRewarded();
    const r = await AdMob.showRewardVideoAd();
    if (r && (r.amount ?? 1) >= 0) {
      const s = settings.value;
      const today = todayKey();
      const count = s.stonesDay === today ? s.stonesToday : 0;
      if (count >= MAX_REWARDS_PER_DAY) return 'limit';
      patchSettings({ stones: s.stones + REWARD_STONES, stonesDay: today, stonesToday: count + 1 });
      return 'ok';
    }
    return 'unavailable';
  } catch (e) {
    return /CANCELLED|dismissed/i.test(String((e as any)?.code || (e as Error)?.message)) ? 'cancelled' : 'unavailable';
  }
}

export async function showPrivacyOptions() {
  try {
    await AdMob.showPrivacyOptionsForm();
  } catch {
    /* bỏ qua */
  }
}

/** Gọi khi gói Premium thay đổi. */
export async function applyTier() {
  if (adFree()) await hideBanner();
  else if (adsReady.value) {
    await showBanner();
    setTimeout(() => void loadAppOpen(), AD_GAP * 3);
    setTimeout(() => void loadInterstitial(), AD_GAP * 6);
  }
}
