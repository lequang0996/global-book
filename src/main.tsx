import { render } from 'preact';
import { effect } from '@preact/signals';
import { App as CapApp } from '@capacitor/app';
import { SplashScreen } from '@capacitor/splash-screen';
import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
// Font đóng gói trong app (đọc offline): Literata cho kiểu chữ có chân; Mali thay Comic Sans MS trên máy không có sẵn (Android)
import '@fontsource-variable/literata';
import { doodleTile } from './assets/doodle.js';
import '@fontsource/mali/400.css';
import '@fontsource/mali/500.css';
import '@fontsource/mali/600.css';
import '@fontsource/mali/700.css';
import './styles/app.css';
import { App } from './ui/App';
import { back } from './ui/kit';
import { loadSettings, settings, patchSettings, isPremium } from './core/settings';
import { loadCachedConfig } from './core/config';
import { refreshStories } from './core/library';
import { refreshReadyFlags, syncResources, syncIfStale } from './core/resources';
import { initAds } from './core/ads';
import { initBilling } from './core/billing';
import { checkFlexibleUpdate } from './core/update';
import { isNative } from './core/platform';

// hình nền doodle tự vẽ cho toàn app (sáng: nét xanh đậm, tối: nét xanh ngọc)
document.documentElement.style.setProperty('--doodle-l', doodleTile('#1E3A6E', 0.14));
document.documentElement.style.setProperty('--doodle-d', doodleTile('#43D4F2', 0.1));

let servicesStarted = false;
/** Các dịch vụ chạy sau khi người dùng đã chọn ngôn ngữ (UMP phải hiện sau popup ngôn ngữ). */
async function startServices() {
  if (servicesStarted) return;
  servicesStarted = true;
  await initAds();
  void initBilling();
  void checkFlexibleUpdate();
  void syncResources();
}

async function boot() {
  await loadSettings();
  patchSettings({ launches: settings.value.launches + 1 });

  effect(() => {
    const dark = settings.value.theme === 'dark' && isPremium(); // giao diện tối: gói Plus/Pro
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.lang = settings.value.uiLang || 'vi';
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0A1222' : '#fbf7f0');
    if (isNative) void SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {});
  });

  await loadCachedConfig();
  await refreshStories();
  await refreshReadyFlags();

  render(<App onLanguageChosen={() => void startServices()} />, document.getElementById('app')!);

  if (isNative) {
    // màn hình luôn sáng khi đang mở ứng dụng
    void KeepAwake.keepAwake().catch(() => {});
    CapApp.addListener('resume', () => {
      void KeepAwake.keepAwake().catch(() => {});
      if (servicesStarted) syncIfStale();
    });
    CapApp.addListener('backButton', () => {
      if (!back()) void CapApp.minimizeApp();
    });
    void SplashScreen.hide();
  } else {
    // bản web: giữ màn hình sáng bằng Screen Wake Lock nếu trình duyệt hỗ trợ
    void KeepAwake.keepAwake().catch(() => {});
  }
  if (settings.value.uiLang) void startServices();
}

void boot();
