import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon, Flag } from './icons';
import { back, go, Item, Seg, Switch, toast, pickFile } from './kit';
import { settings, patchSettings } from '../core/settings';
import { appConfig } from '../core/config';
import { voices, preview } from '../core/tts';
import { showPrivacyOptions, privacyOptionsRequired } from '../core/ads';
import { APP_VERSION, PRIVACY_URL, SUPPORT_EMAIL } from '../core/env';
import { resStatus, dictReady, lacReady, syncResources, importResourceFile } from '../core/resources';
import { db } from '../core/db';
import { isNative } from '../core/platform';

export function SettingsPage() {
  const s = settings.value;
  const [keysText, setKeysText] = useState(s.geminiKeys.join('\n'));
  const [vlist, setVlist] = useState<{ name: string; lang: string; i: number }[]>([]);
  const ttsLang = (s.readLang === 'auto' ? s.uiLang : s.readLang) === 'en' ? 'en' : 'vi';
  useEffect(() => {
    void voices().then((vs) => setVlist(vs.map((v, i) => ({ name: v.name, lang: v.lang, i })).filter((v) => v.lang.toLowerCase().startsWith(ttsLang))));
  }, [ttsLang]);
  const models = appConfig.value.gemini.model_choices || appConfig.value.gemini.models || [];

  const clearTr = async () => {
    const d = await db();
    const tx = d.transaction('texts', 'readwrite');
    let cur = await tx.store.openCursor();
    while (cur) {
      if (cur.key.endsWith('|tr:en')) await cur.delete();
      cur = await cur.continue();
    }
    await tx.done;
    toast(t('cleared'));
  };

  return (
    <div class="page">
      <div class="page-inner narrow">
        <div class="topbar">
          <h1>{t('settingsTitle')}</h1>
        </div>

        <div class="section-title">{t('secAppearance')}</div>
        <div class="card stack" style={{ gap: 16 }}>
          <div class="field">
            <label>{t('language')}</label>
            <Seg
              value={s.uiLang || 'vi'}
              onChange={(v) => patchSettings({ uiLang: v })}
              options={[
                { v: 'vi', label: <><Flag code="vi" size={18} /> {t('langVi')}</> },
                { v: 'en', label: <><Flag code="en" size={18} /> {t('langEn')}</> },
              ]}
            />
          </div>
          <div class="field">
            <label>{t('theme')}</label>
            <Seg
              value={s.theme}
              onChange={(v) => patchSettings({ theme: v })}
              options={[
                { v: 'light', label: <><Icon name="sun" size={16} /> {t('themeLight')}</> },
                { v: 'dark', label: <><Icon name="moon" size={16} /> {t('themeDark')}</> },
              ]}
            />
          </div>
        </div>

        <div class="section-title">{t('secReading')}</div>
        <div class="card stack" style={{ gap: 16 }}>
          <div class="field">
            <label>{t('readLang')}</label>
            <Seg
              value={s.readLang}
              onChange={(v) => patchSettings({ readLang: v })}
              options={[
                { v: 'auto', label: t('readLangAuto') },
                { v: 'vi', label: t('langVi') },
                { v: 'en', label: t('langEn') },
              ]}
            />
            <span class="tiny faint">{t('readLangHint')}</span>
          </div>
          <div class="field">
            <label>
              {t('fontSize')} · {s.fontSize}px
            </label>
            <input type="range" min={14} max={30} value={s.fontSize} onInput={(e) => patchSettings({ fontSize: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="row">
            <span class="grow">{t('paper')}</span>
            <Switch on={s.paper} onChange={(v) => patchSettings({ paper: v })} />
          </div>
        </div>

        <div class="section-title">{t('secEditing')}</div>
        <div class="card stack" style={{ gap: 16 }}>
          <div class="field">
            <label>{t('autoEdit')}</label>
            <Seg
              value={s.autoEdit}
              onChange={(v) => patchSettings({ autoEdit: v })}
              options={[
                { v: 'next3', label: t('autoNext3') },
                { v: 'full', label: t('autoFull') },
                { v: 'off', label: t('autoOff') },
              ]}
            />
          </div>
          <div class="field">
            <label>{t('geminiModel')}</label>
            <select class="select" value={s.geminiModel} onChange={(e) => patchSettings({ geminiModel: (e.target as HTMLSelectElement).value })}>
              <option value="">{t('geminiModelDefault')}</option>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div class="field">
            <label>{t('geminiKey')}</label>
            <textarea
              class="textarea"
              style={{ minHeight: 80, fontFamily: 'ui-monospace, monospace', fontSize: 13 }}
              value={keysText}
              placeholder="AIza…"
              autoComplete="off"
              spellcheck={false}
              onInput={(e) => setKeysText((e.target as HTMLTextAreaElement).value)}
              onBlur={() => patchSettings({ geminiKeys: keysText.split(/\s+/).map((k) => k.trim()).filter(Boolean) })}
            />
            <span class="tiny faint">{t('geminiKeyHint')}</span>
          </div>
        </div>

        <div class="section-title">{t('secVoice')}</div>
        <div class="card stack" style={{ gap: 16 }}>
          <div class="field">
            <label>{t('ttsVoice')}</label>
            <select class="select" value={String(s.ttsVoice)} onChange={(e) => patchSettings({ ttsVoice: +(e.target as HTMLSelectElement).value })}>
              <option value="-1">{t('ttsVoiceDefault')}</option>
              {vlist.map((v) => (
                <option key={v.i} value={v.i}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </div>
          <div class="field">
            <label>
              {t('ttsRate')} · {s.ttsRate.toFixed(1)}×
            </label>
            <input type="range" min={0.5} max={3} step={0.1} value={s.ttsRate} onInput={(e) => patchSettings({ ttsRate: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="field">
            <label>
              {t('ttsPitch')} · {s.ttsPitch.toFixed(1)}
            </label>
            <input type="range" min={0.5} max={2} step={0.1} value={s.ttsPitch} onInput={(e) => patchSettings({ ttsPitch: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="row">
            <span class="grow">{t('ttsAutoNext')}</span>
            <Switch on={s.ttsAutoNext} onChange={(v) => patchSettings({ ttsAutoNext: v })} />
          </div>
          <button class="btn btn-soft" onClick={() => preview(ttsLang === 'en' ? 'Hello, this is the Global Book reading voice.' : 'Xin chào, đây là giọng đọc của Global Book.', ttsLang)}>
            <Icon name="speaker" size={18} /> {t('ttsTest')}
          </button>
        </div>

        <div class="section-title">{t('secData')}</div>
        <div class="list">
          <Item icon="download" title={t('resTitle')} desc={dictReady.value ? t('resReady') : t('resMissing')} onClick={() => go({ name: 'resources' })} />
          <Item icon="trash" tone="rose" title={t('clearCache')} onClick={clearTr} />
        </div>

        <div class="section-title">{t('secAbout')}</div>
        <div class="list">
          <Item icon="crown" tone="gold" title={t('navPremium')} onClick={() => go({ name: 'premium' })} />
          <Item icon="help" title={t('navGuide')} onClick={() => go({ name: 'guide' })} />
          {isNative && privacyOptionsRequired.value && <Item icon="shield" tone="teal" title={t('adPrivacy')} onClick={() => void showPrivacyOptions()} />}
          <Item icon="shield" title={t('privacyPolicy')} onClick={() => window.open(PRIVACY_URL, '_system')} />
          <Item icon="mail" title={t('contact')} desc={SUPPORT_EMAIL} onClick={() => window.open(`mailto:${SUPPORT_EMAIL}`, '_system')} />
        </div>
        <p class="center tiny faint" style={{ marginTop: 22 }}>
          Global Book: Read All In One · {t('version', { v: APP_VERSION })} · © FWs
        </p>
      </div>
    </div>
  );
}

export function ResourcesPage() {
  const st = resStatus.value;
  const busy = st.state === 'checking' || st.state === 'downloading';
  const [msg, setMsg] = useState('');
  const onImport = async () => {
    const files = await pickFile('.txt,.zip,text/plain,application/zip', true);
    for (const f of files) {
      setMsg(`${t('importing')} ${f.name}`);
      try {
        await importResourceFile(f.name, await f.arrayBuffer());
        toast(t('resImported', { name: f.name }));
      } catch (e) {
        toast(`${f.name}: ${(e as Error).message}`);
      }
    }
    setMsg('');
  };
  return (
    <div class="page">
      <div class="page-inner narrow">
        <div class="topbar">
          <button class="icon-btn" onClick={back} aria-label={t('back')}>
            <Icon name="back" />
          </button>
          <h1>{t('resTitle')}</h1>
        </div>
        <div class="list">
          <Item icon="book" title={t('resDict')} value={<span class={`badge ${dictReady.value ? 'ok' : 'gold'}`}>{dictReady.value ? t('resOk') : t('resNo')}</span>} />
          <Item icon="userSearch" title={t('resLac')} value={<span class={`badge ${lacReady.value ? 'ok' : 'gold'}`}>{lacReady.value ? t('resOk') : t('resNo')}</span>} />
          <Item icon="settings" title={t('resConfig')} value={<span class="badge">{appConfig.value.version.slice(0, 16)}</span>} />
        </div>
        {busy && (
          <div class="card" style={{ marginTop: 14 }}>
            <div class="row small">
              <div class="spinner" />
              <span class="grow ellipsis">{st.step ? t('resDownloading', { name: st.step, done: st.done + 1, total: st.total }) : t('loading')}</span>
              <b>{Math.round(st.progress * 100)}%</b>
            </div>
            <div class="progress" style={{ marginTop: 10 }}>
              <i style={{ width: `${Math.round(st.progress * 100)}%` }} />
            </div>
          </div>
        )}
        {st.state === 'error' && (
          <div class="notice" style={{ marginTop: 14 }}>
            <Icon name="cloud" />
            <span>{st.error === 'NO_PROXY' ? t('resNoProxy') : t('resError', { e: st.error })}</span>
          </div>
        )}
        <div class="stack" style={{ marginTop: 18 }}>
          <button class="btn btn-gold" disabled={busy} onClick={() => void syncResources()}>
            <Icon name="download" size={18} /> {t('resDownload')}
          </button>
          <button class="btn btn-ghost" disabled={busy} onClick={() => void syncResources(true)}>
            <Icon name="refresh" size={18} /> {t('resRedownload')}
          </button>
          <button class="btn btn-soft" disabled={busy || !!msg} onClick={onImport}>
            {msg ? <div class="spinner" /> : <Icon name="upload" size={18} />} {msg || t('resImport')}
          </button>
          <span class="tiny faint center">{t('resImportSub')}</span>
        </div>
      </div>
    </div>
  );
}
