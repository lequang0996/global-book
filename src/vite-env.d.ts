/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GB_DEV_PROXY?: string;
  readonly VITE_GB_SEALED?: string;
  readonly VITE_ADMOB_BANNER?: string;
  readonly VITE_ADMOB_APP_OPEN?: string;
  readonly VITE_ADMOB_REWARDED?: string;
  readonly VITE_ADMOB_INTERSTITIAL?: string;
  readonly VITE_ADS_TEST?: string;
  /** chỉ bản APK thử trên CI: kho từ điển cache trên máy chạy CI (tools/res_mirror.mjs), lỗi thì tải Drive */
  readonly VITE_GB_DL_MIRROR?: string;
  readonly VITE_APP_VERSION?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
