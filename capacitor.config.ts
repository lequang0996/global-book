import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.fws.globalbook',
  appName: 'Global Book',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    captureInput: false, // true làm WebView báo ô nhập là TYPE_NULL: Gboard không ghép dấu Telex/VNI được
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1200,
      launchAutoHide: true,
      backgroundColor: '#1B3768',
      showSpinner: false,
      androidScaleType: 'CENTER_CROP',
    },
    CapacitorHttp: { enabled: false },
  },
};

export default config;
