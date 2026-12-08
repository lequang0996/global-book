import { useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { t } from '../i18n';
import { Icon } from './icons';
import { Cover, go, Sheet, toast, pickFile } from './kit';
import { stories, importText, importEpub, importUrl } from '../core/library';
import { settings } from '../core/settings';
import { resStatus, dictReady, syncResources } from '../core/resources';
import { bookIdFromUrl } from '../core/sto9';
import { isNative } from '../core/platform';
import type { Story } from '../core/db';

export const addOpen = signal(false);

function greeting() {
  const h = new Date().getHours();
  return h < 11 ? t('greetingMorning') : h < 18 ? t('greetingAfternoon') : t('greetingEvening');
}

export const storyTitle = (s: Story) => (s.lang === 'zh' ? s.viName || s.name : s.name);

function ResourceBanner() {
  const st = resStatus.value;
  const hasZh = stories.value.some((s) => s.lang === 'zh');
  if (st.state === 'downloading' || st.state === 'checking') {
    return (
      <div class="card glass" style={{ marginTop: 14 }}>
        <div class="row">
          <div class="spinner" />
          <div class="grow">
            <b>{t('resPreparing')}</b>
            <div class="small faint ellipsis">{st.step ? t('resDownloading', { name: st.step, done: st.done + 1, total: st.total }) : t('loading')}</div>
          </div>
        </div>
        <div class="progress" style={{ marginTop: 12 }}>
          <i style={{ width: `${Math.round(((st.done + st.progress) / Math.max(1, st.total)) * 100)}%` }} />
        </div>
      </div>
    );
  }
  if (!dictReady.value && (hasZh || st.state === 'error')) {
    return (
      <div class="notice" style={{ marginTop: 14 }}>
        <Icon name="download" />
        <div class="grow">
          <b>{t('resMissing')}</b>
          <div class="small muted">{st.error === 'NO_PROXY' ? t('resNoProxy') : st.error ? t('resError', { e: st.error }) : t('resMissingSub')}</div>
          <div class="row" style={{ marginTop: 10 }}>
            <button class="btn btn-sm btn-gold" onClick={() => void syncResources()}>
              {t('resDownload')}
            </button>
            <button class="btn btn-sm btn-ghost" onClick={() => go({ name: 'resources' })}>
              {t('resImport')}
            </button>
          </div>
        </div>
      </div>
    );
  }
  return null;
}

export function Library() {
  const list = stories.value;
  const [q, setQ] = useState('');
  const last = list[0];
  const filtered = q.trim() ? list.filter((s) => (s.name + ' ' + s.viName).toLowerCase().includes(q.trim().toLowerCase())) : list;
  const s = settings.value;
  return (
    <div class="page">
      <div class="page-inner">
        <div class="topbar">
          <div class="grow">
            <div class="faint small" style={{ fontWeight: 650 }}>
              {greeting()}
            </div>
            <div class="hero-title">
              <span class="grad-text">{t('libraryTitle')}</span>
            </div>
          </div>
          <button class="chip gold" onClick={() => go({ name: 'premium' })} aria-label={t('stonesTitle')}>
            <Icon name="gem" size={16} /> {s.stones}
          </button>
          <button class={`chip ${s.tier !== 'free' ? 'accent' : ''}`} onClick={() => go({ name: 'premium' })} aria-label={t('navPremium')}>
            <Icon name="crown" size={16} />
            {s.tier === 'free' ? '' : s.tier === 'pro' ? 'Pro' : 'Plus'}
          </button>
        </div>

        <ResourceBanner />

        {last && (
          <>
            <div class="section-title">{t('continueReading')}</div>
            <div class="hero-card" onClick={() => go({ name: 'reader', id: last.id, idx: last.lastChapter })}>
              <Cover title={storyTitle(last)} src={last.cover} width={74} />
              <div class="grow" style={{ position: 'relative', zIndex: 1 }}>
                <div class="kicker">{t('continueReading')}</div>
                <h3>{storyTitle(last)}</h3>
                <div class="small" style={{ opacity: 0.85 }}>
                  {t('chapterOf', { a: last.lastChapter + 1, b: last.chapterCount })}
                </div>
                <div class="progress" style={{ marginTop: 10 }}>
                  <i style={{ width: `${Math.round(((last.lastChapter + 1) / Math.max(1, last.chapterCount)) * 100)}%` }} />
                </div>
              </div>
              <Icon name="play" size={26} />
            </div>
          </>
        )}

        <div class="section-title">
          <span>{t('libraryTitle')}</span>
          <span class="faint small">{list.length ? list.length : ''}</span>
        </div>
        {list.length > 6 && (
          <div class="search" style={{ marginBottom: 16 }}>
            <Icon name="search" size={18} />
            <input class="input" placeholder={t('searchStories')} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
          </div>
        )}
        {list.length === 0 ? (
          <div class="empty">
            <div class="art">
              <Icon name="book" size={40} />
            </div>
            <h3>{t('emptyLibrary')}</h3>
            <p>{t('emptyLibrarySub')}</p>
            <button class="btn btn-primary" onClick={() => (addOpen.value = true)}>
              <Icon name="plus" /> {t('addStory')}
            </button>
          </div>
        ) : (
          <div class="shelf">
            {filtered.map((st) => (
              <button class="book" key={st.id} onClick={() => go({ name: 'story', id: st.id })}>
                <Cover title={storyTitle(st)} src={st.cover} seal={st.lang === 'zh' ? '書' : '✦'} />
                <div class="name">{storyTitle(st)}</div>
                <div class="sub">
                  {t('chapters', { n: st.chapterCount })}
                  {st.editedCount ? ` · ${t('editedCount', { n: st.editedCount })}` : ''}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function AddSheet() {
  const [mode, setMode] = useState<'menu' | 'link'>('menu');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState('');
  const close = () => !busy && (addOpen.value = false);

  const onFile = async () => {
    const files = await pickFile('.epub,.txt,text/plain,application/epub+zip', true);
    if (!files.length) return;
    let lastStory: Story | null = null;
    for (const f of files) {
      setBusy(t('importing'));
      try {
        const buf = await f.arrayBuffer();
        lastStory = /\.epub$/i.test(f.name) ? await importEpub(f.name, buf) : await importText(f.name, buf);
        toast(t('imported', { name: storyTitle(lastStory) }));
      } catch (e) {
        toast(t('importFailed', { e: (e as Error).message }));
      }
    }
    setBusy('');
    addOpen.value = false;
    if (lastStory) go({ name: 'story', id: lastStory.id });
  };

  const onLink = async () => {
    const u = url.trim();
    if (!bookIdFromUrl(u)) {
      toast(t('unsupportedUrl'));
      return;
    }
    setBusy(t('fetchingToc'));
    try {
      const s = await importUrl(u);
      toast(t('imported', { name: storyTitle(s) }));
      addOpen.value = false;
      go({ name: 'story', id: s.id });
    } catch (e) {
      toast(t('importFailed', { e: (e as Error).message }));
    } finally {
      setBusy('');
    }
  };

  return (
    <Sheet onClose={close} title={t('addStory')}>
      {busy ? (
        <div class="row" style={{ padding: '28px 4px' }}>
          <div class="spinner" />
          <b>{busy}</b>
        </div>
      ) : mode === 'menu' ? (
        <div class="list">
          <button class="item" onClick={onFile}>
            <span class="ic">
              <Icon name="file" size={20} />
            </span>
            <span class="grow">
              <div class="t">{t('importFile')}</div>
              <div class="d">{t('importFileSub')}</div>
            </span>
            <Icon name="chevronRight" size={18} class="faint" />
          </button>
          <button class="item" onClick={() => setMode('link')}>
            <span class="ic gold">
              <Icon name="globe" size={20} />
            </span>
            <span class="grow">
              <div class="t">{t('readOnline')}</div>
              <div class="d">{t('readOnlineSub')}</div>
            </span>
            <Icon name="chevronRight" size={18} class="faint" />
          </button>
        </div>
      ) : (
        <div class="stack">
          <div class="field">
            <label>{t('pasteLink')}</label>
            <input
              class="input"
              inputMode="url"
              autoFocus
              placeholder={t('linkPlaceholder')}
              value={url}
              onInput={(e) => setUrl((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => e.key === 'Enter' && onLink()}
            />
          </div>
          {!isNative && <div class="small faint">{t('webOnlyNotice')}</div>}
          <div class="row">
            <button class="btn btn-ghost" onClick={() => setMode('menu')}>
              {t('back')}
            </button>
            <button class="btn btn-primary grow" onClick={onLink} disabled={!url.trim()}>
              <Icon name="download" size={18} /> {t('fetch')}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
