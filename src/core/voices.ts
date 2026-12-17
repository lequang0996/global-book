/**
 * Model giọng đọc AI (KorvaTTS, gói Pro): tải về files/korva bằng code Android (VoiceStore.java), không tạo file âm thanh.
 * Nguồn: Hugging Face (dogenthq/KorvaTTS, bản gốc fp32) là nguồn CHÍNH; lỗi thì dự phòng bản phụ korva.zip trong thư mục NER
 * trên Drive của app (bản APK thử trên CI lấy korva.zip từ kho cache của CI trước, `dlMirrorUrl`, như từ điển).
 * Mua Pro / Ultimate (hoặc mở app khi đang là Pro) mà chưa có model thì tự tải khi có Wi-Fi (`initAutoVoices`).
 */
import { signal, effect } from '@preact/signals';
import { settings, isPro } from './settings';
import { isNative } from './platform';
import { Engine } from './web/site';
import { remote, driveDownloadUrl, dlMirrorUrl } from './remote';
import { dictReady } from './resources';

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
  name: 'hf' | 'drive';
  files: { url: string; alt?: string[]; path: string; size: number }[];
  bytes: number;
}
const hfSource = (): VoiceSrc => {
  const files = HF_FILES.map(([p, size]) => ({ url: HF + p, path: p, size }));
  return { name: 'hf', files, bytes: files.reduce((n, f) => n + f.size, 0) };
};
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
/** Dung lượng sẽ tải (nguồn chính). */
export const voiceBytes = () => hfSource().bytes;

export interface VoiceStatus {
  installed: boolean;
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
function listen() {
  if (listening) return;
  listening = true;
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
      for (const get of [async () => hfSource(), driveSource]) {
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

/** Mạng có tính phí (4G…): model ~400 MB chỉ tự tải khi có Wi-Fi. */
const metered = () => {
  const c = (navigator as any).connection;
  return !!c && (c.type === 'cellular' || c.saveData === true);
};

/** Gói Pro / Ultimate chưa có model giọng AI: tự tải (Wi-Fi), sau khi tải xong từ điển để không tranh mạng. */
export function initAutoVoices() {
  if (!isNative) return;
  let tried = false;
  const tryAuto = async () => {
    if (tried || !isPro() || !dictReady.value || metered()) return;
    const st = await refreshVoices();
    if (!st || st.installed || st.busy || tried) return;
    tried = true;
    void installVoices();
  };
  effect(() => {
    void settings.value.tier; // đổi gói (mua Pro / Ultimate) thì thử lại
    void dictReady.value;
    void tryAuto();
  });
  (navigator as any).connection?.addEventListener?.('change', () => void tryAuto());
}
