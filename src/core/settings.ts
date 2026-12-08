import { signal, effect } from '@preact/signals';
import { Preferences } from '@capacitor/preferences';

export type UiLang = 'vi' | 'en';
export type Theme = 'light' | 'dark';
export type Tier = 'free' | 'plus' | 'pro';

export interface Settings {
  uiLang: UiLang | null; // null = chưa chọn -> hiện popup chọn ngôn ngữ
  theme: Theme;
  readLang: 'auto' | UiLang; // ngôn ngữ đọc; auto = theo ngôn ngữ giao diện
  fontSize: number;
  lineHeight: number;
  fontFamily: 'serif' | 'sans'; // sans = Comic (Comic Sans MS / Mali)
  fontV: number; // 2 = đã chuyển sang font Comic mặc định
  paper: boolean; // nền giấy ngà ở chế độ sáng
  autoEdit: 'next3' | 'full';
  geminiKeys: string[]; // API key của người dùng, chỉ lưu trên máy (không vào config/Drive)
  geminiModel: string; // '' = theo cấu hình trên Drive
  ttsRate: number;
  ttsPitch: number;
  ttsVoice: number; // -1 = mặc định
  ttsAutoNext: boolean;
  introSeen: boolean;
  launches: number;
  tier: Tier;
  tierCheckedAt: number;
  stones: number;
  stonesDay: string;
  stonesToday: number;
  nerMinLen: number;
  nerMaxLen: number;
  nerMinFreq: number;
  nerTypes: ('PER' | 'LOC' | 'ORG')[];
  sleepCustom: number; // số phút hẹn giờ tự nhập lần trước (0 = chưa có)
  checkinDay: string; // ngày điểm danh gần nhất (yyyy-mm-dd)
  checkinStreak: number; // số ngày điểm danh liên tiếp trong chu kỳ 30 ngày
}

export const DEFAULTS: Settings = {
  uiLang: null,
  theme: 'light',
  readLang: 'auto',
  fontSize: 19,
  lineHeight: 1.8,
  fontFamily: 'sans',
  fontV: 2,
  paper: true,
  autoEdit: 'next3',
  geminiKeys: [],
  geminiModel: '',
  ttsRate: 1.0,
  ttsPitch: 1.0,
  ttsVoice: -1,
  ttsAutoNext: true,
  introSeen: false,
  launches: 0,
  tier: 'free',
  tierCheckedAt: 0,
  stones: 0,
  stonesDay: '',
  stonesToday: 0,
  nerMinLen: 2,
  nerMaxLen: 5,
  nerMinFreq: 2,
  nerTypes: ['PER', 'LOC', 'ORG'],
  sleepCustom: 0,
  checkinDay: '',
  checkinStreak: 0,
};

const KEY = 'gb.settings.v1';
export const settings = signal<Settings>({ ...DEFAULTS });
export const settingsReady = signal(false);

export async function loadSettings(): Promise<void> {
  try {
    const { value } = await Preferences.get({ key: KEY });
    if (value) {
      const v = { ...DEFAULTS, ...JSON.parse(value) };
      if (v.autoEdit !== 'full') v.autoEdit = 'next3';
      if ((v.fontV || 0) < 2) (v.fontFamily = 'sans'), (v.fontV = 2);
      v.ttsRate = Math.min(8, Math.max(0.5, Number(v.ttsRate) || 1));
      settings.value = v;
    }
  } catch {
    /* giữ mặc định */
  }
  settingsReady.value = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  effect(() => {
    const v = settings.value;
    clearTimeout(timer);
    timer = setTimeout(() => void Preferences.set({ key: KEY, value: JSON.stringify(v) }), 150);
  });
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  settings.value = { ...settings.value, [key]: value };
}

export function patchSettings(p: Partial<Settings>) {
  settings.value = { ...settings.value, ...p };
}

/** Ngôn ngữ dùng để đọc truyện (ngôn ngữ đích của bản dịch). */
export function readingLang(): UiLang {
  const s = settings.value;
  if (s.readLang !== 'auto') return s.readLang;
  return s.uiLang || 'vi';
}

export const isPremium = () => settings.value.tier !== 'free';
export const isPro = () => settings.value.tier === 'pro';
