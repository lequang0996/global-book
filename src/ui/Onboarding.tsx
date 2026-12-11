import { useState } from 'preact/hooks';
import { t, type Key } from '../i18n';
import { Icon, Flag, Logo, type IconName } from './icons';
import { back, Modal, stack } from './kit';
import { patchSettings, settings, type UiLang } from '../core/settings';
import { GUIDE_VI, GUIDE_EN } from './guideContent';

export const GUIDE: { icon: IconName; t: Key; d: Key }[] = [
  { icon: 'plus', t: 'guide1t', d: 'guide1d' },
  { icon: 'book', t: 'guide2t', d: 'guide2d' },
  { icon: 'sparkles', t: 'guide3t', d: 'guide3d' },
  { icon: 'shield', t: 'guide4t', d: 'guide4d' },
  { icon: 'userSearch', t: 'guide5t', d: 'guide5d' },
  { icon: 'speaker', t: 'guide6t', d: 'guide6d' },
  { icon: 'globe', t: 'guide7t', d: 'guide7d' },
  { icon: 'gem', t: 'guide8t', d: 'guide8d' },
];

/** Popup chọn ngôn ngữ ở lần mở app đầu tiên. */
export function LanguagePicker({ onDone }: { onDone: () => void }) {
  const guess: UiLang = (navigator.language || '').toLowerCase().startsWith('vi') ? 'vi' : 'en';
  const [sel, setSelState] = useState<UiLang>(settings.value.uiLang || guess);
  const setSel = (l: UiLang) => {
    setSelState(l);
    patchSettings({ uiLang: l }); // xem trước chữ theo ngôn ngữ đang chọn
  };
  if (!settings.value.uiLang) queueMicrotask(() => patchSettings({ uiLang: sel }));
  return (
    <Modal onClose={() => {}} dismissable={false}>
      <div class="center">
        <Logo size={72} />
        <h2 style={{ marginTop: '14px' }}>{t('chooseLanguage')}</h2>
        <p class="muted small" style={{ marginTop: '0px' }}>
          {t('chooseLanguageSub')}
        </p>
      </div>
      <div class="stack" style={{ margin: '18px 0 22px' }}>
        {(['vi', 'en'] as const).map((l) => (
          <button key={l} class={`lang-card ${sel === l ? 'on' : ''}`} onClick={() => setSel(l)}>
            <Flag code={l} size={34} />
            {l === 'vi' ? 'Tiếng Việt' : 'English'}
            <span class="check">
              <Icon name="check" size={16} stroke={3} />
            </span>
          </button>
        ))}
      </div>
      <button
        class="btn btn-primary btn-block"
        onClick={() => {
          patchSettings({ uiLang: sel });
          onDone();
        }}
      >
        {t('continue')}
      </button>
    </Modal>
  );
}

/** Giới thiệu nhanh sau khi chọn ngôn ngữ (một lần). */
export function Intro({ onDone }: { onDone: () => void }) {
  const steps = GUIDE.slice(0, 4);
  const [i, setI] = useState(0);
  const st = steps[i];
  const finish = () => {
    patchSettings({ introSeen: true });
    onDone();
  };
  return (
    <Modal onClose={finish}>
      <div class="center">
        <div class="intro-art">
          <Icon name={st.icon} size={54} stroke={1.5} />
        </div>
        <h2>{t(st.t)}</h2>
        <p class="muted" style={{ lineHeight: 1.6 }}>
          {t(st.d)}
        </p>
        <div class="dots">
          {steps.map((_, k) => (
            <i key={k} class={k === i ? 'on' : ''} />
          ))}
        </div>
      </div>
      <div class="row">
        <button class="btn btn-ghost" onClick={finish}>
          {t('introSkip')}
        </button>
        <button class="btn btn-primary grow" onClick={() => (i < steps.length - 1 ? setI(i + 1) : finish())}>
          {i < steps.length - 1 ? t('introNext') : t('introStart')}
        </button>
      </div>
    </Modal>
  );
}

export function GuidePage() {
  return (
    <div class="page">
      <div class="page-inner narrow">
        <div class="topbar">
          {stack.value.length > 1 && (
            <button class="icon-btn" onClick={back} aria-label={t('back')}>
              <Icon name="back" />
            </button>
          )}
          <h1>{t('guideTitle')}</h1>
        </div>
        <div class="card stack" style={{ gap: '22px' }}>
          {(settings.value.uiLang === 'en' ? GUIDE_EN : GUIDE_VI).map((g) => (
            <div class="guide-step" key={g.title}>
              <span class="n">
                <Icon name={g.icon} size={20} />
              </span>
              <div>
                <h3>{g.title}</h3>
                {g.text && <p>{g.text}</p>}
                {g.steps && (
                  <ul class="guide-list">
                    {g.steps.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
