/** Tải xuống: lượt tải trong ngày (mua thêm bằng kim cương) và danh sách truyện đang tải / đang chờ (menu thanh trên). */
import { Sheet, Cover, go, toast } from './kit';
import { Icon } from './icons';
import { t } from '../i18n';
import { stories } from '../core/library';
import { settings, isPro, isPremium } from '../core/settings';
import { dlJobs, dlQuota, dlParallel, dlWaiting, buyDownloads, cancelDownload, dlStory, clearFinished, dlEta, type DlJob } from '../core/download';
import { storyTitle } from './Library';

/** Số truyện đang tải + đang chờ (huy hiệu ở menu). */
export const dlActiveCount = () => Object.values(dlJobs.value).filter((j) => j.state !== 'done' && j.state !== 'stopped').length;

/** Thẻ lượt tải hôm nay; Free/Plus có nút mua thêm (1 kim cương = 1 chương). */
export function DlQuotaCard() {
  const q = dlQuota();
  if (isPro()) {
    return (
      <div class="dlq dlq-pro">
        <Icon name="crown" size={18} /> <span class="grow">{t('dlQuotaPro')}</span>
      </div>
    );
  }
  const bal = settings.value.stones;
  const need = dlWaiting();
  const buy = (n: number) => {
    if (buyDownloads(n)) toast(t('dlBought', { n }));
  };
  const opts = [...new Set([10, 50, 100, need].filter((n) => n > 0))].sort((a, b) => a - b).slice(0, 4);
  return (
    <div class="dlq col">
      <div class="row" style={{ gap: '8px' }}>
        <Icon name="download" size={18} />
        <b class="grow">{t('dlQuotaLine', { left: Math.max(0, q.max - q.used), max: q.max })}</b>
        {q.bonus > 0 && <span class="badge gold">{t('dlBonus', { n: q.bonus })}</span>}
      </div>
      {q.left <= 0 && <div class="small" style={{ color: 'var(--danger)' }}>{t('dlLimitHit')}</div>}
      <div class="tiny faint">{t('dlBuySub', { n: bal })}</div>
      <div class="row wrap" style={{ gap: '6px' }}>
        {opts.map((n) => (
          <button class="btn btn-sm btn-soft" key={n} disabled={bal < n} onClick={() => buy(n)}>
            <Icon name="gem" size={14} /> {n === need ? t('dlBuyAll', { n }) : t('dlBuyN', { n })}
          </button>
        ))}
        {bal < 10 && (
          <button class="btn btn-sm btn-ghost" onClick={() => go({ name: 'stones' })}>
            {t('unlockEarn')}
          </button>
        )}
      </div>
      <div class="tiny faint">{isPremium() ? t('dlPlanPlus') : t('dlPlanFree')}</div>
    </div>
  );
}

/** "2 giờ 15 phút", "40 phút", "dưới 1 phút" (làm tròn lên phút). */
export function fmtDuration(ms: number): string {
  const m = Math.ceil(ms / 60000);
  if (m <= 1) return t('etaUnder1');
  const h = Math.floor(m / 60);
  return h ? (m % 60 ? t('etaHM', { h, m: m % 60 }) : t('etaH', { h })) : t('etaM', { m });
}

/** Dòng trạng thái của một truyện trong hàng tải. */
export function dlStateText(j: DlJob): string {
  const eta = dlEta(j);
  const tail = eta == null ? '' : ` · ${t('dlEta', { t: fmtDuration(eta) })}`;
  if (j.state === 'running') return t('dlRunning', { a: j.done, b: j.total }) + tail;
  if (j.state === 'queued') return t('dlStateQueued', { a: j.done, b: j.total }) + tail;
  if (j.state === 'limit') return t('dlStateLimit', { a: j.done, b: j.total });
  if (j.state === 'paused') return t('dlStatePaused', { a: j.done, b: j.total });
  if (j.state === 'stopped') return t('dlStateStopped', { a: j.done, b: j.total });
  return t('dlStateDone', { a: j.done - j.failed, b: j.total });
}

export function DownloadsSheet({ onClose }: { onClose: () => void }) {
  const jobs = Object.values(dlJobs.value).sort((a, b) => a.at - b.at);
  const finished = jobs.some((j) => j.state === 'done' || j.state === 'stopped');
  return (
    <Sheet onClose={onClose} title={t('dlNav')}>
      <DlQuotaCard />
      <div class="tiny faint" style={{ margin: '10px 2px' }}>
        {t('dlParallelNote', { n: dlParallel() })}
      </div>
      {jobs.length === 0 ? (
        <div class="empty">{t('dlEmpty')}</div>
      ) : (
        <div class="dl-list">
          {jobs.map((j) => {
            const st = stories.value.find((x) => x.id === j.storyId) || dlStory(j.storyId);
            const name = st ? storyTitle(st) : j.storyId;
            const live = j.state !== 'done' && j.state !== 'stopped';
            return (
              <div class={`dl-row ${j.state}`} key={j.storyId}>
                <button class="dl-open" onClick={() => (onClose(), go({ name: 'story', id: j.storyId }))}>
                  <Cover title={name} src={st?.cover} width={40} seal="書" />
                  <span class="grow" style={{ minWidth: '0px' }}>
                    <b class="ellipsis">{name}</b>
                    <small>
                      {dlStateText(j)}
                      {j.failed > 0 && ` · ${t('dlFailed', { n: j.failed })}`}
                    </small>
                    <span class="progress" style={{ marginTop: '6px' }}>
                      <i style={{ width: `${Math.round((j.done / Math.max(1, j.total)) * 100)}%` }} />
                    </span>
                  </span>
                </button>
                {live && (
                  <button class="icon-btn plain" onClick={() => cancelDownload(j.storyId)} aria-label={t('dlCancel')}>
                    <Icon name="close" size={18} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {finished && (
        <button class="btn btn-ghost btn-block" style={{ marginTop: '12px' }} onClick={clearFinished}>
          {t('dlClear')}
        </button>
      )}
    </Sheet>
  );
}
