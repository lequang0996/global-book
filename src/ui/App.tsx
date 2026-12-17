import { useState } from 'preact/hooks';
import { ReportHost } from './Report';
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
import { HubPage } from './Hub';
import { PolicyPage } from './Policy';
import { OnlinePage } from './Online';
import { settings } from '../core/settings';
import { current, queue } from '../core/queue';
import { updateState, updateProgress, completeUpdate } from '../core/update';

export function App({ onLanguageChosen }: { onLanguageChosen: () => void }) {
  const [phase, setPhase] = useState<'lang' | 'intro' | 'app'>(
    settings.value.uiLang === null ? 'lang' : settings.value.introSeen ? 'app' : 'intro',
  );
  const r = route();
  const isReader = r.name === 'reader' || r.name === 'hub'; // không có thanh điều hướng

  let page;
  switch (r.name) {
    case 'hub':
      page = <HubPage />;
      break;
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
    case 'policy':
      page = <PolicyPage />;
      break;
    case 'stones':
      page = <StonesPage />;
      break;
    case 'resources':
      page = <ResourcesPage />;
      break;
    case 'online':
      page = <OnlinePage />;
      break;
    default:
      page = <Library />;
  }

  const tabs = [
    { name: 'library' as const, icon: 'library' as const, label: t('navLibrary') },
    { name: 'settings' as const, icon: 'settings' as const, label: t('navSettings') },
  ];
  const activeTab = r.name === 'story' || r.name === 'stones' || r.name === 'premium' ? 'library' : r.name === 'resources' || r.name === 'guide' || r.name === 'policy' ? 'settings' : r.name;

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
          <button class={`rail-item ${activeTab === 'online' ? 'on' : ''}`} onClick={() => goTab({ name: 'online' })}>
            <Icon name="compass" /> {t('navOnline')}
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
          {[tabs[0], { name: 'online' as const, icon: 'compass' as const, label: t('navOnline') }, tabs[1]].map((tb) => (
            <button
              key={tb.name}
              class={`tab ${activeTab === tb.name ? 'on' : ''}`}
              onClick={() => goTab({ name: tb.name } as any)}
              aria-label={tb.label}
              aria-current={activeTab === tb.name ? 'page' : undefined}
            >
              {/* tab đang chọn nổi lên thành nút tròn màu (trước đây chỉ tab Online luôn nổi) */}
              <span class="tab-ico">
                <Icon name={tb.icon} size={activeTab === tb.name ? 26 : 22} stroke={activeTab === tb.name ? 2 : undefined} />
              </span>
              <span class="tab-lbl">{tb.label}</span>
            </button>
          ))}
        </nav>
      )}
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
      <ReportHost />
      <UnlockHost />
      <Toasts />
    </div>
  );
}


function QueueCard() {
  const j = current.value;
  if (!j) return null;
  return (
    <div class="card" style={{ padding: '12px' }}>
      <div class="row small">
        <ProgressRing p={j.progress} />
        <b class="grow">{t('queueTitle')}</b>
      </div>
      <div class="tiny faint ellipsis" style={{ marginTop: '6px' }}>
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
