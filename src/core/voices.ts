/**
 * Giọng đọc mới tiếng Việt (KorvaTTS, gói Pro, chỉ giao diện tiếng Việt): gói Pro / Ultimate tự tải từ GitHub khi có Wi-Fi, không hỏi
 * (`initAutoVoices`); chọn giọng mới khi chưa tải xong thì tải luôn.
 * Hai phần: (1) mô-đun `voice` (ONNX Runtime) do Google Play tải theo nhu cầu (Play Feature Delivery; app không tự tải mã chạy),
 * (2) model tải về files/korva bằng code Android (VoiceStore.java). Đọc thẳng ra loa, không tạo file âm thanh.
 * Nguồn: korva.zip (fp32) trong gói tài nguyên mã hoá trên GitHub là nguồn CHÍNH; lỗi thì Hugging Face (dogenthq/KorvaTTS, file gốc),
 * rồi korva.zip trong thư mục NER trên Drive của app (bản APK thử trên CI lấy korva.zip từ kho cache của CI trước, `dlMirrorUrl`, như từ điển).
 */
import { signal, effect } from '@preact/signals';
import { settings, isPro } from './settings';
import { dictReady } from './resources';
import { isNative } from './platform';
import { Engine } from './web/site';
import { remote, driveDownloadUrl, dlMirrorUrl } from './remote';
import { fetchPackManifest, PACK_BASES } from './pack';

export const VOICE_IDS = ['khanh_vy', 'bao_kim', 'ngoc_huyen', 'phuong_linh', 'quynh_nhu', 'gia_bao', 'hoang_nam', 'huu_dat', 'quang_huy', 'thanh_phong'] as const;
const STYLE_SIZE: Record<string, number> = {
  bao_kim: 271241, gia_bao: 271907, hoang_nam: 271277, huu_dat: 271469, khanh_vy: 270909,
  ngoc_huyen: 273504, phuong_linh: 271332, quang_huy: 271867, quynh_nhu: 271427, thanh_phong: 270538,
};
const HF = 'https://huggingface.co/dogenthq/KorvaTTS/resolve/main/';
const HF_FILES: [string, number][] = [
  ['onnx/duration_predictor.onnx', 3573391],
  ['onnx/text_encoder.onnx', 35678255],
  ['onnx/tts.json', 8493],
  ['onnx/unicode_indexer.json', 277676],
  ['onnx/vector_estimator.onnx', 256700640],
  ['onnx/vocoder.onnx', 101426104],
  ...VOICE_IDS.map((v) => [`voice_styles/${v}.json`, STYLE_SIZE[v]] as [string, number]),
];

export interface VoiceSrc {
  name: 'gh' | 'hf' | 'drive';
  files: { url: string; alt?: string[]; path: string; size: number; parts?: { p: string; n: number }[]; bases?: string[] }[];
  bytes: number;
}
const hfSource = (): VoiceSrc => {
  const files = HF_FILES.map(([p, size]) => ({ url: HF + p, path: p, size }));
  return { name: 'hf', files, bytes: files.reduce((n, f) => n + f.size, 0) };
};
/** korva.zip trong gói tài nguyên mã hoá trên GitHub (nguồn chính, `core/pack.ts`). */
async function packSource(): Promise<VoiceSrc | null> {
  try {
    const m = await fetchPackManifest(async (url) => {
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    const z = m.ner.find((f) => /^korva\.zip$/i.test(f.name));
    return z ? { name: 'gh', files: [{ url: '', path: 'korva.zip', size: z.size, parts: z.parts, bases: PACK_BASES }], bytes: z.size } : null;
  } catch {
    return null;
  }
}
async function driveSource(): Promise<VoiceSrc | null> {
  try {
    const man = await remote.manifest();
    const z = man.ner.find((f) => /^korva\.zip$/i.test(f.name));
    if (!z) return null;
    const drive = driveDownloadUrl(z.id);
    const mirror = dlMirrorUrl(z);
    return { name: 'drive', files: [{ url: mirror || drive, alt: mirror ? [drive] : [], path: 'korva.zip', size: z.size }], bytes: z.size };
  } catch {
    return null;
  }
}

export interface VoiceStatus {
  installed: boolean;
  /** mô-đun giọng đọc (Google Play) đã cài */
  module: boolean;
  busy: boolean;
  bytes: number;
}
export const voiceStatus = signal<VoiceStatus | null>(null);
/** % đang tải (null = không tải) */
export const voiceProgress = signal<number | null>(null);
export const voiceError = signal('');

export async function refreshVoices(): Promise<VoiceStatus | null> {
  if (!isNative) return null;
  try {
    voiceStatus.value = await Engine.voiceStatus();
  } catch {
    /* plugin chưa có */
  }
  return voiceStatus.value;
}

let listening = false;
let running: Promise<boolean> | null = null;
let waiter: ((p: any) => void) | null = null;
let modWaiter: ((p: any) => void) | null = null;
function listen() {
  if (listening) return;
  listening = true;
  void Engine.addListener('voiceModule', (p: any) => {
    if (p.total) voiceProgress.value = Math.round((p.got / p.total) * 100);
    if (p.done || p.error) modWaiter?.(p);
  });
  void Engine.addListener('voice', (p: any) => {
    if (p.total) voiceProgress.value = Math.round((p.got / p.total) * 100);
    if (p.done || p.error) waiter?.(p);
  });
}

/** Tải model: Hugging Face trước, lỗi thì dự phòng Drive / kho cache CI. Trả true khi xong. */
export function installVoices(): Promise<boolean> {
  if (running) return running;
  running = (async () => {
    listen();
    voiceError.value = '';
    voiceProgress.value = 0;
    try {
      // 1) phần chạy giọng đọc (Google Play); bản cài tay (APK thử) không có -> MODULE_UNAVAILABLE
      const st0 = await refreshVoices();
      if (!st0?.module) {
        const end = new Promise<any>((res) => (modWaiter = res));
        await Engine.voiceModule();
        const r = await end;
        if (!r.done) {
          voiceError.value = r.error || 'MODULE_UNAVAILABLE';
          return false;
        }
        voiceProgress.value = 0;
      }
      if (st0?.installed) return true;
      // 2) model
      for (const get of [packSource, async () => hfSource(), driveSource]) {
        const src = await get();
        if (!src) continue;
        const end = new Promise<any>((res) => (waiter = res));
        try {
          await Engine.voiceInstall({ files: src.files });
        } catch (e) {
          voiceError.value = (e as Error).message;
          continue;
        }
        const r = await end;
        if (r.done && r.installed) return true;
        voiceError.value = r.error || 'INCOMPLETE';
      }
      return false;
    } finally {
      waiter = null;
      modWaiter = null;
      voiceProgress.value = null;
      running = null;
      await refreshVoices();
    }
  })();
  return running;
}

export async function removeVoices() {
  await Engine.voiceRemove();
  await refreshVoices();
}

/** Mạng có tính phí (4G…): model ~370 MB chỉ tự tải khi có Wi-Fi. */
const metered = () => {
  const c = (navigator as any).connection;
  return !!c && (c.type === 'cellular' || c.saveData === true);
};

/**
 * Gói Pro / Ultimate, giao diện tiếng Việt, chưa có giọng đọc mới: tự tải (không hỏi) khi có Wi-Fi, sau khi tải xong từ điển
 * để không tranh mạng. Mua gói / đổi sang tiếng Việt / có Wi-Fi trở lại thì thử lại. Lỗi thì lần mở app sau thử tiếp.
 */
export function initAutoVoices() {
  if (!isNative) return;
  let tried = false;
  const tryAuto = async () => {
    if (tried || !isPro() || settings.value.uiLang !== 'vi' || !dictReady.value || metered()) return;
    const st = await refreshVoices();
    if (!st || (st.installed && st.module) || st.busy || tried) return;
    tried = true;
    void installVoices();
  };
  effect(() => {
    void settings.value.tier; // mua Pro / Ultimate
    void settings.value.uiLang;
    void dictReady.value;
    void tryAuto();
  });
  (navigator as any).connection?.addEventListener?.('change', () => void tryAuto());
}
