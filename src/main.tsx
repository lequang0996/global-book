import { render } from 'preact';
import { effect } from '@preact/signals';
import { App as CapApp } from '@capacitor/app';
import { SplashScreen } from '@capacitor/splash-screen';
import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';
// Font duy nhất, đóng gói trong app (đọc offline): Itim (OFL, có tiếng Việt) cho giao diện và nội dung truyện
import '@fontsource/itim/latin-400.css'; // font duy nhất của app (OFL, kiểu Comic)
import '@fontsource/itim/latin-ext-400.css';
import '@fontsource/itim/vietnamese-400.css';
import { doodleTile } from './assets/doodle.js';
import './styles/app.css';
import { Capacitor } from '@capacitor/core';

// app Android: tắt các hiệu ứng làm mờ nặng (backdrop-filter, blur lớn, mask) — driver đồ hoạ của một số máy/trình giả lập
// (vd. BlueStacks trên GPU NVIDIA) sập khi vẽ chúng
if (Capacitor.isNativePlatform()) document.documentElement.dataset.native = '1';
import { App } from './ui/App';
import { back } from './ui/kit';
import { autoBackup, autoRestore } from './core/backup';
import { loadSettings, settings, patchSettings, isPremium } from './core/settings';
import { loadCachedConfig } from './core/config';
import { refreshStories, stories } from './core/library';
import { refreshReadyFlags, syncResources, syncIfStale } from './core/resources';
import { initAds } from './core/ads';
import { initBilling } from './core/billing';
import { checkIntegrity } from './core/guard';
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
  // từ điển + model tải ngay, không chờ quảng cáo: khởi động quảng cáo (UMP, AdMob, banner) có thể treo khi mạng chặn
  // quảng cáo, trước đây làm màn "Đang chuẩn bị dữ liệu" đứng mãi ở "Chưa có" mà không báo lỗi
  void syncResources();
  void initBilling();
  void checkFlexibleUpdate();
  await initAds();
}

async function boot() {
  await loadSettings();
  void checkIntegrity();
  patchSettings({ launches: settings.value.launches + 1 });
  // cài lại app: Android đã khôi phục bản sao lưu tự động -> nạp lại dữ liệu
  await autoRestore();

  effect(() => {
    const dark = settings.value.theme === 'dark' && isPremium(); // giao diện tối: gói Plus/Pro
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.lang = settings.value.uiLang || 'vi';
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0A1222' : '#fbf7f0');
    if (isNative) void SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {});
  });

  await loadCachedConfig();
  await refreshStories();
  void import('./core/library').then((m) => m.fixEditedCounts()); // số "Đã biên tập" của bản cũ bị sai: đếm lại một lần
  void import('./core/download').then((m) => m.restoreDownloads()); // tải tiếp các truyện còn trong hàng
  void import('./core/queue').then((m) => m.restoreEdits()); // biên tập tiếp các chương người dùng đã xếp
  void import('./core/stats').then(async (m) => {
    m.startStats(); // thống kê: thời gian đọc / nghe, chương đã đọc
    const { listChapters } = await import('./core/db');
    await m.initStats(stories.value, async (id) => (await listChapters(id)).map((c) => c.idx));
  });
  void import('./core/ttsChapters').then((m) => m.reattachTts()); // phần Android vẫn đang đọc (giao diện vừa dựng lại): nối lại phiên nghe
  void import('./core/background').then((m) => m.initBackgroundWork()); // đang biên tập: dịch vụ nền giữ app chạy khi ở nền
  void import('./core/voices').then((m) => m.initAutoVoices()); // gói Pro / Ultimate: tự tải giọng đọc mới (Wi-Fi, không hỏi)
  void import('./core/updates').then((m) => m.initAutoUpdates()); // gói Pro: tự kiểm tra chương mới mỗi ngày (code Android)
  await refreshReadyFlags();

  render(<App onLanguageChosen={() => void startServices()} />, document.getElementById('app')!);

  if (isNative) {
    // màn hình luôn sáng khi đang mở ứng dụng
    void KeepAwake.keepAwake().catch(() => {});
    CapApp.addListener('resume', () => {
      void KeepAwake.keepAwake().catch(() => {});
      if (servicesStarted) syncIfStale();
    });
    CapApp.addListener('pause', () => void autoBackup());
    CapApp.addListener('backButton', () => {
      if (!back()) void CapApp.minimizeApp();
    });
    void SplashScreen.hide();
  } else {
    // bản web: giữ màn hình sáng bằng Screen Wake Lock nếu trình duyệt hỗ trợ
    void KeepAwake.keepAwake().catch(() => {});
    // bản web: xin lưu trữ bền (truyện, từ điển, cài đặt, API key) để trình duyệt không tự xoá khi thiếu dung lượng
    void navigator.storage?.persist?.().catch(() => false);
  }
  if (settings.value.uiLang) void startServices();
}

// Bản APK thử (quảng cáo test) có móc cho kiểm tra tự động trên CI (tools/flow_check.mjs điều khiển app qua WebView);
// bản AAB lên Play (quảng cáo thật) không có. Bản web dev cũng có (scripts/screenshots.mjs dùng để chuyển màn hình).
if ((isNative && import.meta.env.VITE_ADS_TEST !== '0') || import.meta.env.DEV) {
  void import('./testHook').then((m) => m.installTestHook());
}

void boot();
