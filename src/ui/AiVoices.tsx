/**
 * Chọn giọng đọc (Cài đặt → Giọng đọc). Giao diện tiếng Việt (Android): giọng mặc định của máy + 10 giọng tiếng Việt chạy trên máy (KorvaTTS, gói Pro). Pro / Ultimate tự tải sẵn khi có Wi-Fi; chọn giọng mới khi chưa có thì tải luôn, không hỏi (phần chạy giọng qua Google Play
 * + model, `core/voices.ts`). Giọng đọc thẳng ra loa, không tạo file âm thanh.
 */
import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon } from './icons';
import { go, toast, confirmBox, Seg, Select } from './kit';
import { settings, patchSettings, isPro } from '../core/settings';
import { isNative } from '../core/platform';
import { Engine } from '../core/web/site';
import { voiceStatus, voiceProgress, voiceError, refreshVoices, installVoices, removeVoices, VOICE_IDS } from '../core/voices';

const NAME_KEY: Record<string, string> = {
  khanh_vy: 'voiceKhanhVy', bao_kim: 'voiceBaoKim', ngoc_huyen: 'voiceNgocHuyen', phuong_linh: 'voicePhuongLinh', quynh_nhu: 'voiceQuynhNhu',
  gia_bao: 'voiceGiaBao', hoang_nam: 'voiceHoangNam', huu_dat: 'voiceHuuDat', quang_huy: 'voiceQuangHuy', thanh_phong: 'voiceThanhPhong',
};
const mb = (n: number) => Math.round(n / 1048576);
/** Giọng mới (tiếng Việt) chỉ có ở giao diện tiếng Việt, trên Android. */
export const aiVoicesShown = () => isNative && settings.value.uiLang === 'vi';

/** Ô chọn giọng: giọng Google (vlist) + giọng mới. */
export function VoicePicker({ vlist }: { vlist: { name: string; lang: string; i: number }[] }) {
  const s = settings.value;
  const ai = aiVoicesShown();
  useEffect(() => void (ai && refreshVoices()), [ai]);
  const value = ai && s.ttsAi ? `ai:${s.ttsAi}` : s.uiLang === 'vi' ? 'g:-1' : `g:${s.ttsVoice}`;
  const opts = [
    { v: 'g:-1', label: t('ttsVoiceDefault') },
    // giao diện tiếng Việt: chỉ giọng mặc định của máy + giọng mới; giao diện khác: các giọng Google của máy
    ...(s.uiLang === 'vi' ? [] : vlist.map((v) => ({ v: `g:${v.i}`, label: v.name, sub: v.lang }))),
    ...(ai ? VOICE_IDS.map((id) => ({ v: `ai:${id}`, label: t(NAME_KEY[id] as any), sub: t('aiVoiceSub') })) : []),
  ];
  const pick = async (v: string) => {
    if (v.startsWith('g:')) return patchSettings({ ttsVoice: Number(v.slice(2)), ttsAi: '' });
    const id = v.slice(3);
    if (!isPro()) {
      toast(t('aiNeedPro'));
      return go({ name: 'premium' });
    }
    const st = voiceStatus.value || (await refreshVoices());
    if (st?.installed && st.module) return patchSettings({ ttsAi: id });
    // gói Pro / Ultimate: tải luôn, không hỏi (thường đã tự tải sẵn khi có Wi-Fi)
    toast(t('aiInstalling', { p: voiceProgress.value ?? 0 }));
    if (await installVoices()) patchSettings({ ttsAi: id });
    else toast(/^MODULE_/.test(voiceError.value) ? t('aiNoModule') : t('aiFailed', { e: voiceError.value || '?' }), 6000);
  };
  return (
    <>
      <div class="field">
        <label>{t('ttsVoice')}</label>
        <Select title={t('ttsVoice')} value={value} onChange={(v) => void pick(v)} options={opts} />
      </div>
      {ai && <AiVoiceExtras />}
    </>
  );
}

/** Đang tải / chất lượng / nghe thử / xoá của giọng mới. */
function AiVoiceExtras() {
  const s = settings.value;
  const st = voiceStatus.value;
  const prog = voiceProgress.value;
  const [playing, setPlaying] = useState(false);
  if (prog != null || st?.busy)
    return (
      <div class="row small muted" data-ai-installing>
        <div class="spinner" /> {t('aiInstalling', { p: prog ?? 0 })}
      </div>
    );
  if (!s.ttsAi || !st?.installed) return null;
  const listen = async () => {
    if (playing) {
      setPlaying(false);
      return void Engine.voicePreviewStop();
    }
    setPlaying(true);
    try {
      await Engine.voicePreview({ voice: s.ttsAi, text: t('aiSample'), rate: s.ttsRate, steps: s.ttsAiSteps || 16 });
    } catch {
      /* dừng / lỗi */
    }
    setPlaying(false);
  };
  const remove = async () => {
    if (!(await confirmBox(t('aiRemoveConfirm'), { danger: true, okText: t('delete') }))) return;
    patchSettings({ ttsAi: '' });
    await removeVoices();
  };
  return (
    <div class="ai-voices" data-ai-voices>
      <div class="field">
        <label>{t('aiQuality')}</label>
        <Seg
          value={String(s.ttsAiSteps || 16)}
          onChange={(v) => patchSettings({ ttsAiSteps: Number(v) })}
          options={[
            { v: '4', label: t('aiFast') },
            { v: '8', label: t('aiGood') },
            { v: '16', label: t('aiBest') },
          ]}
        />
        <div class="small muted" style={{ marginTop: '6px' }}>
          {t('aiQualityHint')}
        </div>
      </div>
      <div class="row" style={{ gap: '8px' }}>
        <button class="btn btn-soft grow" onClick={listen}>
          <Icon name={playing ? 'pause' : 'speaker'} size={18} /> {t('aiPreview')}
        </button>
        <button class="btn btn-ghost btn-sm" onClick={remove} aria-label={t('aiRemove')}>
          <Icon name="trash" size={16} /> {mb(st.bytes)} MB
        </button>
      </div>
    </div>
  );
}
