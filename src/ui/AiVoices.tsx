/**
 * Giọng đọc AI (gói Pro, chỉ Android): tải model KorvaTTS về máy (code Android tải, VoiceStore.java), chọn 1 trong 10 giọng,
 * nghe thử, chọn chất lượng, xoá model. Model lấy từ `korva.zip` trong thư mục NER trên Drive của app nếu có (bản fp32: bản nén int8 chậm gấp ~10 lần),
 * không thì tải bản gốc từ Hugging Face (dogenthq/KorvaTTS, Apache-2.0). Giọng đọc thẳng, không tạo file âm thanh.
 */
import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon } from './icons';
import { go, toast, confirmBox, Seg } from './kit';
import { settings, patchSettings, isPro } from '../core/settings';
import { Engine } from '../core/web/site';
import { remote, driveDownloadUrl } from '../core/remote';

const VOICES: [string, string][] = [
  ['khanh_vy', 'voiceKhanhVy'],
  ['bao_kim', 'voiceBaoKim'],
  ['ngoc_huyen', 'voiceNgocHuyen'],
  ['phuong_linh', 'voicePhuongLinh'],
  ['quynh_nhu', 'voiceQuynhNhu'],
  ['gia_bao', 'voiceGiaBao'],
  ['hoang_nam', 'voiceHoangNam'],
  ['huu_dat', 'voiceHuuDat'],
  ['quang_huy', 'voiceQuangHuy'],
  ['thanh_phong', 'voiceThanhPhong'],
];
const HF = 'https://huggingface.co/dogenthq/KorvaTTS/resolve/main/';
const HF_FILES: [string, number][] = [
  ['onnx/duration_predictor.onnx', 3573391],
  ['onnx/text_encoder.onnx', 35678255],
  ['onnx/tts.json', 8493],
  ['onnx/unicode_indexer.json', 277676],
  ['onnx/vector_estimator.onnx', 256700640],
  ['onnx/vocoder.onnx', 101426104],
  ...(Object.entries({ bao_kim: 271241, gia_bao: 271907, hoang_nam: 271277, huu_dat: 271469, khanh_vy: 270909, ngoc_huyen: 273504, phuong_linh: 271332, quang_huy: 271867, quynh_nhu: 271427, thanh_phong: 270538 }) as [string, number][]).map(([v, n]) => [`voice_styles/${v}.json`, n] as [string, number]),
];

interface Src {
  files: { url: string; path: string; size: number }[];
  bytes: number;
}
/** Nguồn tải: korva.zip trên Drive của app nếu có, không thì Hugging Face. */
async function source(): Promise<Src> {
  try {
    const man = await remote.manifest();
    const z = man.ner.find((f) => /^korva\.zip$/i.test(f.name));
    if (z) return { files: [{ url: driveDownloadUrl(z.id), path: 'korva.zip', size: z.size }], bytes: z.size };
  } catch {
    /* không có mạng tới Apps Script: dùng Hugging Face */
  }
  const files = HF_FILES.map(([p, size]) => ({ url: HF + p, path: p, size }));
  return { files, bytes: files.reduce((n, f) => n + f.size, 0) };
}

const mb = (n: number) => Math.round(n / 1048576);

export function AiVoices() {
  const s = settings.value;
  const [st, setSt] = useState<{ installed: boolean; busy: boolean; bytes: number } | null>(null);
  const [prog, setProg] = useState<number | null>(null);
  const [src, setSrc] = useState<Src | null>(null);
  const [playing, setPlaying] = useState(false);
  const refresh = () => Engine.voiceStatus().then(setSt).catch(() => {});
  useEffect(() => {
    void refresh();
    void source().then(setSrc);
    const h = Engine.addListener('voice', (p: any) => {
      if (p.error) {
        setProg(null);
        toast(t('aiFailed', { e: p.error }), 5000);
      } else if (p.done) {
        setProg(null);
        void refresh();
      } else if (p.total) setProg(Math.round((p.got / p.total) * 100));
    });
    return () => void h.then((x: any) => x.remove());
  }, []);

  const pro = isPro();
  const install = async () => {
    const sr = src || (await source());
    setProg(0);
    await Engine.voiceInstall({ files: sr.files }).catch((e: Error) => {
      setProg(null);
      toast(t('aiFailed', { e: e.message }));
    });
  };
  const remove = async () => {
    if (!(await confirmBox(t('aiRemoveConfirm'), { danger: true, okText: t('delete') }))) return;
    await Engine.voiceRemove();
    patchSettings({ ttsAi: '' });
    void refresh();
  };
  const listen = async (v: string) => {
    if (playing) {
      setPlaying(false);
      return void Engine.voicePreviewStop();
    }
    setPlaying(true);
    try {
      await Engine.voicePreview({ voice: v, text: t('aiSample'), rate: s.ttsRate, steps: s.ttsAiSteps || 4 });
    } catch {
      /* dừng / lỗi */
    }
    setPlaying(false);
  };

  return (
    <div class="ai-voices" data-ai-voices>
      <div class="row" style={{ gap: '8px' }}>
        <Icon name="sparkles" size={18} />
        <b class="grow">{t('aiTitle')}</b>
        {!pro && <Icon name="lock" size={16} />}
      </div>
      <div class="tiny faint">{t('aiSub')}</div>
      {!pro ? (
        <button class="btn btn-gold btn-sm" onClick={() => go({ name: 'premium' })}>
          <Icon name="crown" size={16} /> {t('aiNeedPro')}
        </button>
      ) : !st ? null : !st.installed ? (
        <button class="btn btn-soft" disabled={prog != null} onClick={install} data-ai-install>
          {prog != null ? (
            <>
              <div class="spinner" /> {t('aiInstalling', { p: prog })}
            </>
          ) : (
            <>
              <Icon name="download" size={18} /> {t('aiInstall', { mb: src ? mb(src.bytes) : '…' })}
            </>
          )}
        </button>
      ) : (
        <>
          <div class="chips">
            <button class={`chip-btn ${!s.ttsAi ? 'on' : ''}`} onClick={() => patchSettings({ ttsAi: '' })}>
              {t('aiSystem')}
            </button>
            {VOICES.map(([v, k]) => (
              <button key={v} data-ai-voice={v} class={`chip-btn ${s.ttsAi === v ? 'on' : ''}`} onClick={() => patchSettings({ ttsAi: v })}>
                {t(k as any)}
              </button>
            ))}
          </div>
          {s.ttsAi && (
            <>
              <div class="field">
                <label>{t('aiQuality')}</label>
                <Seg
                  value={String(s.ttsAiSteps || 4)}
                  onChange={(v) => patchSettings({ ttsAiSteps: Number(v) })}
                  options={[
                    { v: '4', label: t('aiFast') },
                    { v: '8', label: t('aiGood') },
                    { v: '16', label: t('aiBest') },
                  ]}
                />
              </div>
              <button class="btn btn-soft" onClick={() => listen(s.ttsAi)}>
                <Icon name={playing ? 'pause' : 'speaker'} size={18} /> {t('aiPreview')}
              </button>
              <div class="tiny faint">{t('aiOnlyVi')}</div>
            </>
          )}
          <div class="row tiny faint">
            <span class="grow">{t('aiInstalled', { mb: mb(st.bytes) })}</span>
            <button class="btn btn-sm btn-ghost" onClick={remove}>
              <Icon name="trash" size={15} /> {t('aiRemove')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
