import { signal, effect } from '@preact/signals';
import { Preferences } from '@capacitor/preferences';
import { kvGet, kvSet } from './db';
import { later } from './platform';
import { packWallet, unpackWallet, pickWallet, stripWallet, WALLET_MARK } from './wallet';

export type UiLang = 'vi' | 'en';
export type Theme = 'light' | 'dark';
export type Tier = 'free' | 'plus' | 'pro' | 'ultimate';

export interface Settings {
  uiLang: UiLang | null; // null = chưa chọn -> hiện popup chọn ngôn ngữ
  qtReorder?: boolean; // convert: sắp lại trật tự câu (qt/reorder.ts, thử nghiệm); mặc định bật
  theme: Theme;
  readLang: string; // ngôn ngữ đọc (mã trong READ_LANGS); 'auto' = theo ngôn ngữ giao diện
  fontSize: number;
  lineHeight: number;
  paper: boolean; // nền giấy ngà ở chế độ sáng
  geminiKeys: string[]; // API key của người dùng, chỉ lưu trên máy (không vào config/Drive)
  ttsRate: number;
  ttsPitch: number;
  ttsVoice: number; // -1 = mặc định
  ttsAutoNext: boolean;
  /** giọng đọc AI trên máy (KorvaTTS, gói Pro, chỉ tiếng Việt): tên giọng, rỗng = giọng TTS của máy */
  ttsAi: string;
  /** số bước khử nhiễu của giọng AI (nhiều hơn = hay hơn nhưng chậm hơn) */
  ttsAiSteps: number;
  /** đã đổi mặc định chất lượng giọng AI sang "Cân bằng" (8 bước) một lần */
  ttsAiStepsV: number;
  introSeen: boolean;
  launches: number;
  /** lần cuối hiện quảng cáo mở app (ms): giới hạn 1 lần/5 phút phải nhớ qua các lần mở app */
  lastAppOpen: number;
  /** quảng cáo xen kẽ: số chương đã chuyển từ lần hiện trước, lần cuối hiện (ms) */
  interChapters: number;
  lastInter: number;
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
  exportMonth: string; // tháng (yyyy-mm) của bộ đếm lượt xuất EPUB
  exportCount: number; // số lượt xuất EPUB đã dùng trong tháng đó
  dictMonth: string; // tháng (yyyy-mm) của bộ đếm lượt xuất danh sách tên (tính riêng với EPUB)
  dictCount: number; // số lượt xuất danh sách tên đã dùng trong tháng đó
  dlDay: string; // ngày (yyyy-mm-dd) của bộ đếm lượt tải chương
  dlCount: number; // số chương đã tải trong ngày đó
  dlBonus: number; // lượt tải đã mua bằng kim cương còn lại
}

export const DEFAULTS: Settings = {
  uiLang: null,
  theme: 'light',
  readLang: 'auto',
  fontSize: 19,
  lineHeight: 1.8,
  paper: true,
  geminiKeys: [],
  ttsRate: 1.0,
  ttsPitch: 1.0,
  ttsVoice: -1,
  ttsAutoNext: true,
  ttsAi: '',
  // mặc định "Cân bằng" (chủ app chọn): máy không tổng hợp kịp tốc độ đọc thì AiSpeaker tự giảm số bước cho tới khi kịp, không ngắt quãng
  ttsAiSteps: 8,
  ttsAiStepsV: 3,
  introSeen: false,
  launches: 0,
  lastAppOpen: 0,
  interChapters: 0,
  lastInter: 0,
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
  exportMonth: '',
  exportCount: 0,
  dictMonth: '',
  dictCount: 0,
  dlDay: '',
  dlCount: 0,
  dlBonus: 0,
};

const KEY = 'gb.settings.v1';
export const settings = signal<Settings>({ ...DEFAULTS });
export const settingsReady = signal(false);

export async function loadSettings(): Promise<void> {
  try {
    const { value } = await Preferences.get({ key: KEY });
    if (value) {
      const saved = JSON.parse(value);
      const packed: unknown = saved.w;
      delete saved.w;
      // ví (kim cương, lượt…) chỉ nhận từ khối mã hoá; số dạng chữ chỉ nhận một lần khi nâng cấp từ bản cũ
      const plain = pickWallet(saved);
      const v = { ...DEFAULTS, ...stripWallet(saved) };
      if (typeof packed === 'string') {
        const w = await unpackWallet(packed);
        if (w) Object.assign(v, w);
        else console.warn('[wallet] invalid, reset');
      } else if (!(await walletMarked())) Object.assign(v, plain);
      delete v.autoEdit; // tuỳ chọn cũ (đã bỏ)
      v.ttsRate = Math.min(8, Math.max(0.5, Number(v.ttsRate) || 1));
      if ((v.ttsAiStepsV || 0) < 3) {
        // bản cũ mặc định 4 bước (Nhanh) / 16 (Hay nhất): đổi một lần sang Cân bằng
        v.ttsAiSteps = 8;
        v.ttsAiStepsV = 3;
      }
      settings.value = v;
    }
  } catch {
    /* giữ mặc định */
  }
  settingsReady.value = true;
  let cancel: (() => void) | undefined;
  let chain = Promise.resolve();
  effect(() => {
    const v = settings.value;
    cancel?.();
    // ghi lần lượt (mã hoá là bất đồng bộ: bản cũ không được ghi đè bản mới); `later` chạy được cả khi app ở nền
    cancel = later(() => {
      chain = chain.then(() => saveSettings(v)).catch(() => {});
    }, 150);
  });
}

async function walletMarked(): Promise<boolean> {
  if ((await Preferences.get({ key: WALLET_MARK })).value) return true;
  return !!(await kvGet<number>('wallet:v', 0));
}

let marked = false;
async function saveSettings(v: Settings) {
  const w = await packWallet(v);
  await Preferences.set({ key: KEY, value: JSON.stringify({ ...stripWallet(v), w }) });
  if (!marked) {
    marked = true;
    await Preferences.set({ key: WALLET_MARK, value: '1' });
    await kvSet('wallet:v', 1);
  }
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  settings.value = { ...settings.value, [key]: value };
}

export function patchSettings(p: Partial<Settings>) {
  settings.value = { ...settings.value, ...p };
}

/** Ngôn ngữ dùng để đọc truyện (ngôn ngữ đích của bản dịch). */
export function readingLang(): string {
  const s = settings.value;
  // giao diện tiếng Việt: luôn đọc tiếng Việt (ẩn mọi tính năng dịch sang ngôn ngữ khác)
  if (s.uiLang === 'vi') return 'vi';
  if (s.readLang && s.readLang !== 'auto') return s.readLang;
  return s.uiLang || 'vi';
}
/** Đọc bằng ngôn ngữ khác tiếng Việt -> tab Bản dịch, loại văn bản `tr:<mã>`. */
export const translating = () => readingLang() !== 'vi';
/**
 * Chỉ truyện tiếng Trung có bản biên tập tiếng Việt (HachimiMT) và bản dịch (Gemini dịch TỪ bản biên tập tiếng Việt);
 * truyện ngôn ngữ khác chỉ đọc bản gốc, ở mọi ngôn ngữ đọc.
 */
export const canEdit = (story: { lang: string } | null | undefined) => !story || story.lang === 'zh';
/**
 * Cần API key Gemini? Bản biên tập tiếng Việt luôn do HachimiMT làm trên máy (không cần key);
 * chỉ bản dịch sang ngôn ngữ khác (tab `tr`) gọi Gemini.
 */
export const needsGemini = (story: { lang: string } | null | undefined, tab: 'edit' | 'tr' = 'edit') => tab === 'tr' || (!!story && story.lang !== 'zh');
/** Có cho chọn ngôn ngữ đọc không (chỉ khi giao diện không phải tiếng Việt). */
export const canChooseReadLang = () => settings.value.uiLang !== 'vi';
export const trKind = () => `tr:${readingLang()}` as const;

export const isPremium = () => settings.value.tier !== 'free';
/** Pro hoặc Ultimate (Ultimate có mọi quyền lợi Pro). */
export const isPro = () => settings.value.tier === 'pro' || settings.value.tier === 'ultimate';
/** Ultimate: mua một lần, không quảng cáo, mở khoá mọi tính năng, dùng không giới hạn. */
export const isUltimate = () => settings.value.tier === 'ultimate';
