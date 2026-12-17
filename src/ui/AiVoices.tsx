/**
 * Giọng đọc AI (gói Pro, chỉ Android): tải model KorvaTTS về máy (code Android tải, VoiceStore.java), chọn 1 trong 10 giọng,
 * nghe thử, chọn chất lượng, xoá model. Tải model: `core/voices.ts` (Hugging Face là nguồn chính, Drive / kho cache CI dự phòng; bản nén int8 chậm gấp ~10 lần nên không dùng).
 */
import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon } from './icons';
import { go, toast, confirmBox, Seg } from './kit';
import { settings, patchSettings, isPro } from '../core/settings';
import { Engine } from '../core/web/site';
import { voiceStatus, voiceProgress, voiceError, refreshVoices, installVoices, removeVoices, voiceBytes } from '../core/voices';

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
const mb = (n: number) => Math.round(n / 1048576);

export function AiVoices() {
  const s = settings.value;
  const st = voiceStatus.value;
  const prog = voiceProgress.value;
  const [playing, setPlaying] = useState(false);
  useEffect(() => void refreshVoices(), []);

  const pro = isPro();
  const install = async () => {
    if (!(await installVoices())) toast(t('aiFailed', { e: voiceError.value || '?' }), 5000);
  };
  const remove = async () => {
    if (!(await confirmBox(t('aiRemoveConfirm'), { danger: true, okText: t('delete') }))) return;
    await removeVoices();
    patchSettings({ ttsAi: '' });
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
        <button class="btn btn-soft" disabled={prog != null || st.busy} onClick={install} data-ai-install>
          {prog != null || st.busy ? (
            <>
              <div class="spinner" /> {t('aiInstalling', { p: prog ?? 0 })}
            </>
          ) : (
            <>
              <Icon name="download" size={18} /> {t('aiInstall', { mb: mb(voiceBytes()) })}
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
