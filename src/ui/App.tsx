import { useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon, Logo } from './icons';
import { UnlockHost } from './Unlock';
import { TtsMini } from './TtsMini';
import { route, goTab, ConfirmHost, Toasts, ProgressRing } from './kit';
import { Library, AddSheet, addOpen } from './Library';
import { StoryPage } from './Story';
import { Reader } from './Reader';
import { SettingsPage, ResourcesPage, ResourceGate } from './Settings';
import { essentialsReady } from '../core/resources';
import { PremiumPage, StonesPage } from './Premium';
import { GuidePage, LanguagePicker, Intro } from './Onboarding';
import { settings } from '../core/settings';
import { current, queue, stopAll } from '../core/queue';
import { updateState, updateProgress, completeUpdate } from '../core/update';

export function App({ onLanguageChosen }: { onLanguageChosen: () => void }) {
  const [phase, setPhase] = useState<'lang' | 'intro' | 'app'>(
    settings.value.uiLang === null ? 'lang' : settings.value.introSeen ? 'app' : 'intro',
  );
  const r = route();
  const isReader = r.name === 'reader';

  let page;
  switch (r.name) {
    case 'story':
      page = <StoryPage id={r.id} key={r.id} />;
      break;
    case 'reader':
      page = <Reader id={r.id} idx={r.idx} key={`${r.id}:${r.idx}`} />;
      break;
    case 'settings':
      page = <SettingsPage />;
      break;
    case 'premium':
      page = <PremiumPage />;
      break;
    case 'guide':
      page = <GuidePage />;
      break;
    case 'stones':
      page = <StonesPage />;
      break;
    case 'resources':
      page = <ResourcesPage />;
      break;
    default:
      page = <Library />;
  }

  const tabs = [
    { name: 'library' as const, icon: 'library' as const, label: t('navLibrary') },
    { name: 'premium' as const, icon: 'crown' as const, label: t('navPremium') },
    { name: 'stones' as const, icon: 'gem' as const, label: t('navStones') },
    { name: 'settings' as const, icon: 'settings' as const, label: t('navSettings') },
  ];
  const activeTab = r.name === 'story' ? 'library' : r.name === 'resources' || r.name === 'guide' ? 'settings' : r.name;

  return (
    <div class="shell">
      {!isReader && (
        <nav class="rail" aria-label="Main">
          <div class="brand">
            <Logo size={42} />
            <div>
              <b>{t('appName')}</b>
              <small>{t('appTagline')}</small>
            </div>
          </div>
          <button class="btn btn-primary rail-add" onClick={() => (addOpen.value = true)}>
            <Icon name="plus" size={20} /> {t('addStory')}
          </button>
          {tabs.map((tb) => (
            <button key={tb.name} class={`rail-item ${activeTab === tb.name ? 'on' : ''}`} onClick={() => goTab({ name: tb.name } as any)}>
              <Icon name={tb.icon} /> {tb.label}
            </button>
          ))}
          <div class="grow" />
          <QueueCard />
        </nav>
      )}
      <main class="main">{page}</main>
      {!isReader && (
        <nav class="tabbar" aria-label="Main">
          {tabs.slice(0, 2).map((tb) => (
            <button key={tb.name} class={`tab ${activeTab === tb.name ? 'on' : ''}`} onClick={() => goTab({ name: tb.name } as any)}>
              <Icon name={tb.icon} />
              {tb.label}
            </button>
          ))}
          <button class="tab-add" onClick={() => (addOpen.value = true)} aria-label={t('addStory')}>
            <Icon name="plus" size={26} stroke={2.2} />
          </button>
          {tabs.slice(2).map((tb) => (
            <button key={tb.name} class={`tab ${activeTab === tb.name ? 'on' : ''}`} onClick={() => goTab({ name: tb.name } as any)}>
              <Icon name={tb.icon} />
              {tb.label}
            </button>
          ))}
        </nav>
      )}
      {!isReader && <JobPill />}
      <TtsMini />
      <UpdateBar />
      {addOpen.value && <AddSheet />}
      {phase === 'lang' && (
        <LanguagePicker
          onDone={() => {
            setPhase(settings.value.introSeen ? 'app' : 'intro');
            onLanguageChosen();
          }}
        />
      )}
      {phase === 'intro' && <Intro onDone={() => setPhase('app')} />}
      {phase === 'app' && !essentialsReady() && <ResourceGate />}
      <ConfirmHost />
      <UnlockHost />
      <Toasts />
    </div>
  );
}

function JobPill() {
  const j = current.value;
  if (!j) return null;
  return (
    <div class="job-pill" role="status">
      <span class="job-ic">
        <ProgressRing p={j.progress} />
        <Icon name="sparkles" size={13} />
      </span>
      <span class="job-t">
        <small>
          {j.kind === 'tr:en' ? t('jobTranslating') : t('jobEditing')}
          {queue.value.length > 0 && ` · ${t('jobLeft', { n: queue.value.length.toLocaleString() })}`}
        </small>
        <b class="ellipsis">{j.label}</b>
      </span>
      <button class="btn btn-sm btn-soft" onClick={stopAll}>
        {t('stop')}
      </button>
    </div>
  );
}

function QueueCard() {
  const j = current.value;
  if (!j) return null;
  return (
    <div class="card" style={{ padding: 12 }}>
      <div class="row small">
        <ProgressRing p={j.progress} />
        <b class="grow">{t('queueTitle')}</b>
      </div>
      <div class="tiny faint ellipsis" style={{ marginTop: 6 }}>
        {j.label}
      </div>
      {queue.value.length > 0 && <div class="tiny faint">{t('queueWaiting', { n: queue.value.length })}</div>}
    </div>
  );
}

function UpdateBar() {
  const st = updateState.value;
  if (st === 'none') return null;
  return (
    <div class="update-bar">
      <Icon name="download" />
      <span class="grow small" style={{ fontWeight: 650 }}>
        {st === 'ready' ? t('updateReady') : t('updateDownloading', { p: Math.round(updateProgress.value * 100) })}
      </span>
      {st === 'ready' && (
        <button class="btn btn-sm btn-gold" onClick={() => void completeUpdate()}>
          {t('updateRestart')}
        </button>
      )}
    </div>
  );
}
