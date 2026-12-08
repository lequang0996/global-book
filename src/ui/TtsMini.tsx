/** Bong bóng nghe dùng chung toàn app: vẫn hiện (và vẫn đọc) khi đã rời màn đọc; chỉ dừng khi bấm ✕. */
import { t } from '../i18n';
import { Icon } from './icons';
import { go, route } from './kit';
import { stories } from '../core/library';
import * as tts from '../core/tts';

export function Ring({ p }: { p: number }) {
  const r = 20;
  const c = 2 * Math.PI * r;
  return (
    <svg class="tb-ring" viewBox="0 0 44 44" aria-hidden="true">
      <circle cx="22" cy="22" r={r} />
      <circle cx="22" cy="22" r={r} class="on" stroke-dasharray={c} stroke-dashoffset={c * (1 - p)} />
    </svg>
  );
}

export function TtsMini() {
  const state = tts.ttsState.value;
  const seg = tts.ttsSeg.value;
  if (state === 'stopped' || !seg) return null;
  const [sid, sidx] = seg.key.split('|');
  const idx = Number(sidx);
  const r = route();
  // màn đọc của đúng chương đang nghe có bong bóng riêng
  if (r.name === 'reader' && r.id === sid && r.idx === idx) return null;
  const story = stories.value.find((s) => s.id === sid);
  const title = story ? (story.lang === 'zh' && story.viName) || story.name : '';
  return (
    <div class={`tts-bubble global ${r.name === 'reader' ? 'in-reader' : ''}`}>
      <button class="tb-cover" onClick={() => go({ name: 'reader', id: sid, idx })} aria-label={t('rdPlayer')}>
        {story?.cover ? <img src={story.cover} alt="" referrerpolicy="no-referrer" /> : <span>{title}</span>}
      </button>
      <button class="tb-play" onClick={() => (state === 'playing' ? tts.pause() : tts.resume())} aria-label={state === 'playing' ? t('ttsPause') : t('ttsPlay')}>
        <Ring p={tts.progress()} />
        <Icon name={state === 'playing' ? 'pause' : 'play'} size={18} />
      </button>
      <button onClick={() => tts.skip(1)} aria-label={t('rdForward')}>
        <Icon name="forward" size={20} />
      </button>
      <button onClick={() => tts.skipChapter(1)} aria-label={t('rdNextCh')}>
        <Icon name="skipNext" size={20} />
      </button>
      <button onClick={() => tts.close()} aria-label={t('ttsStop')}>
        <Icon name="close" size={20} />
      </button>
    </div>
  );
}
