import { useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { t } from '../i18n';
import { Icon, Logo } from './icons';
import { Cover, go, Sheet, toast, pickFile } from './kit';
import { stories, importText, importEpub, importUrl } from '../core/library';
import { settings } from '../core/settings';
import { resStatus, dictReady } from '../core/resources';
import { bookIdFromUrl } from '../core/sto9';
import { isNative } from '../core/platform';
import type { Story } from '../core/db';

export const addOpen = signal(false);

function greeting() {
  const h = new Date().getHours();
  return h < 11 ? t('greetingMorning') : h < 18 ? t('greetingAfternoon') : t('greetingEvening');
}

export const storyTitle = (s: Story) => (s.lang === 'zh' ? s.viName || s.name : s.name);

/** Tài nguyên tải ngầm: chỉ hiện thanh tiến trình gọn khi đang tải lần đầu. */
function ResourceBanner() {
  const st = resStatus.value;
  if (st.state !== 'downloading') return null;
  const pct = Math.round(((st.done + st.progress) / Math.max(1, st.total)) * 100);
  return (
    <div class="res-strip" role="status">
      <div class="spinner" />
      <span class="grow ellipsis small">{dictReady.value ? t('resUpdating') : t('resPreparing')} · {pct}%</span>
      <div class="progress"><i style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export function Library() {
  const list = stories.value;
  const [q, setQ] = useState('');
  const last = list[0];
  const filtered = q.trim() ? list.filter((s) => (s.name + ' ' + s.viName).toLowerCase().includes(q.trim().toLowerCase())) : list;
  const s = settings.value;
  return (
    <div class="page bg-lib">
      <div class="page-inner">
        <header class="lib-hero">
          <svg class="lib-hero-art" viewBox="0 0 200 200" aria-hidden="true">
            <g fill="none" stroke="currentColor" stroke-width="1.4">
              <circle cx="100" cy="100" r="92" />
              <ellipse cx="100" cy="100" rx="38" ry="92" />
              <ellipse cx="100" cy="100" rx="70" ry="92" />
              <path d="M100 8v184M8 100h184M20 54h160M20 146h160" />
            </g>
          </svg>
          <div class="lib-hero-top">
            <Logo size={44} />
            <div class="lib-hero-t">
              <small>{greeting()}</small>
              <h1>{t('appName')}</h1>
            </div>
            <button class="lib-chip gold" onClick={() => go({ name: 'stones' })} aria-label={t('stonesTitle')}>
              <Icon name="gem" size={15} /> {s.stones}
            </button>
            <button class={`lib-chip ${s.tier !== 'free' ? 'pro' : ''}`} onClick={() => go({ name: 'premium' })} aria-label={t('navPremium')}>
              <Icon name="crown" size={15} />
              {s.tier === 'free' ? '' : s.tier === 'pro' ? 'Pro' : 'Plus'}
            </button>
          </div>
          {list.length > 0 && (
            <label class="lib-search">
              <Icon name="search" size={18} />
              <input placeholder={t('searchStories')} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
              {q && (
                <button onClick={() => setQ('')} aria-label="×">
                  <Icon name="close" size={16} />
                </button>
              )}
            </label>
          )}
        </header>

        <ResourceBanner />

        {last && !q.trim() && (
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
          <span class="faint small">{q.trim() ? `${filtered.length}/${list.length}` : list.length || ''}</span>
        </div>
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
            {!q.trim() && <button class="book add-tile" onClick={() => (addOpen.value = true)}>
              <span class="add-cover">
                <span class="add-plus">
                  <Icon name="plus" size={26} stroke={2.2} />
                </span>
                <b>{t('addStory')}</b>
                <small>{t('addStorySub')}</small>
              </span>
            </button>}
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
