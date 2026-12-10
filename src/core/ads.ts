/**
 * Google AdMob: biểu ngữ (adaptive, đáy màn hình), quảng cáo mở ứng dụng, quảng cáo tặng thưởng.
 * Luồng xin đồng ý UMP (EEA/UK/Thuỵ Sĩ) chạy TRƯỚC khi khởi tạo AdMob và trước khi tải quảng cáo.
 * Gói Premium: không hiển thị biểu ngữ và quảng cáo mở ứng dụng.
 */
import { signal } from '@preact/signals';
import {
  AdMob, BannerAdPluginEvents, BannerAdPosition, BannerAdSize, AppOpenAdPluginEvents, AdmobConsentStatus,
  type AdMobBannerSize,
} from '@capacitor-community/admob';
import { App } from '@capacitor/app';
import { AD_IDS, ADS_TEST } from './env';
import { isNative, todayKey } from './platform';
import { settings, patchSettings, isPremium } from './settings';

/** Khoảng cách giữa hai lần tải quảng cáo (ms). */
const AD_GAP = 2500;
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
    // Quảng cáo tải lần lượt, không bao giờ cùng lúc: mỗi quảng cáo là một WebView vẽ chung luồng GPU với giao diện app,
    // nhiều cái cùng vẽ (thêm video của quảng cáo tặng thưởng) làm driver đồ hoạ của trình giả lập (BlueStacks) sập.
    // Quảng cáo tặng thưởng chỉ tải khi người dùng bấm xem (watchRewarded).
    if (!isPremium()) {
      // mở app lạnh: chỉ từ lần mở thứ 2 trở đi; hiện quảng cáo mở app trước, banner sau khi nó đóng
      if (settings.value.launches >= 2 && appOpenDue()) {
        await loadAppOpen();
        if (await showAppOpen()) return void App.addListener('resume', () => void showAppOpen());
      }
      await sleep(AD_GAP);
      await showBanner();
      setTimeout(() => void loadAppOpen(), AD_GAP * 3);
    }
    App.addListener('resume', () => void showAppOpen());
  } catch {
    /* không có quảng cáo vẫn dùng app bình thường */
  }
}

export async function showBanner() {
  if (!adsReady.value || isPremium() || bannerShown) return;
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
  if (!adsReady.value || isPremium() || appOpenLoaded) return;
  try {
    await AdMob.loadAppOpen({ adId: AD_IDS.appOpen });
    appOpenLoaded = true;
  } catch {
    appOpenLoaded = false;
  }
}

function appOpenDue(): boolean {
  const now = Date.now();
  return now >= suppressAppOpenUntil && now - (settings.value.lastAppOpen || 0) >= 4 * 3600_000;
}

/** Hiện quảng cáo mở app: tối đa 1 lần / 4 giờ, không hiện ngay sau quảng cáo tặng thưởng hay khi đang mua gói. Trả về true nếu đã hiện. */
export async function showAppOpen(): Promise<boolean> {
  if (!adsReady.value || isPremium() || !appOpenDue()) return false;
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
export async function watchRewarded(): Promise<'ok' | 'limit' | 'unavailable' | 'cancelled'> {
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
  if (isPremium()) await hideBanner();
  else if (adsReady.value) {
    await showBanner();
    setTimeout(() => void loadAppOpen(), AD_GAP * 3);
  }
}
