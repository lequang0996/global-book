/**
 * Tải xuống (menu thanh trên, mục duy nhất cho cả 3 bước): lượt tải trong ngày (mua thêm bằng kim cương) và các truyện đang
 * tải -> phân tích Names -> biên tập, tiến độ từng bước, thời gian còn lại, huỷ.
 */
import { Sheet, Cover, go, toast, confirmBox } from './kit';
import { Icon } from './icons';
import { t } from '../i18n';
import { stories } from '../core/library';
import { settings, isPro, isPremium } from '../core/settings';
import { dlJobs, dlQuota, dlWaiting, buyDownloads, cancelDownload, dlStory, clearFinished, dlEta, type DlJob } from '../core/download';
import { storyTitle } from './Library';
import { translating } from '../core/settings';
import { mtReady } from '../core/resources';
import { editStats, editPending, editEta, cancelEdit, clearEditFinished, active, lastError, editHeld, stopAllEdits, dropEditStat, queue } from '../core/queue';
import { usePipeCounts, pipeRows, PipeMeters } from './Pipeline';

const dlLive = (j?: DlJob) => !!j && j.state !== 'done' && j.state !== 'stopped';
/** Số truyện đang tải / phân tích / biên tập hoặc đang chờ (huy hiệu ở menu). */
export const pipeActiveCount = () => {
  const ids = new Set<string>();
  for (const j of Object.values(dlJobs.value)) if (dlLive(j)) ids.add(j.storyId);
  for (const id of Object.keys(editStats.value)) if (editPending(id) > 0) ids.add(id);
  return ids.size;
};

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
  // mọi truyện có việc: đang / đã tải và đang / đã biên tập, theo thứ tự xếp
  const at = new Map<string, number>();
  for (const j of Object.values(dlJobs.value)) at.set(j.storyId, j.at);
  for (const r of Object.values(editStats.value)) if (!at.has(r.storyId)) at.set(r.storyId, r.at);
  const ids = [...at.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  const finished = ids.some((id) => !dlLive(dlJobs.value[id]) && !editPending(id));
  const clear = () => {
    clearFinished();
    clearEditFinished();
  };
  const editing = queue.value.length + active.value.length > 0;
  const stopEdits = async () => {
    if (!(await confirmBox(t('edStopAllConfirm'), { danger: true, okText: t('edStopAll') }))) return;
    stopAllEdits();
    toast(t('edStoppedAll'));
  };
  return (
    <Sheet onClose={onClose} title={t('dlNav')}>
      <DlQuotaCard />
      {!translating() && !mtReady.value && <div class="small" style={{ color: 'var(--danger)', margin: '0 2px 10px' }}>{t('mtMissing')}</div>}
      {lastError.value && <div class="small" style={{ color: 'var(--danger)', margin: '0 2px 10px' }}>{lastError.value}</div>}
      {ids.length === 0 ? (
        <div class="empty">{t('dlEmpty')}</div>
      ) : (
        <div class="dl-list">
          {ids.map((id) => (
            <PipeJobRow key={id} id={id} onClose={onClose} />
          ))}
        </div>
      )}
      {(finished || editing) && (
        <div class="dl-foot">
          {editing && (
            <button class="btn btn-danger-solid" onClick={stopEdits}>
              {t('edStopAll')}
            </button>
          )}
          {finished && (
            <button class="btn btn-danger-solid" onClick={clear}>
              {t('dlClear')}
            </button>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** Một truyện trong Tải xuống: trạng thái bước đang chạy + tiến độ 3 bước + huỷ. */
function PipeJobRow({ id, onClose }: { id: string; onClose: () => void }) {
  const st = stories.value.find((x) => x.id === id) || dlStory(id);
  const name = st ? storyTitle(st) : id;
  const j = dlJobs.value[id];
  const c = usePipeCounts(id);
  const edLeft = editPending(id);
  const edRun = active.value.some((a) => a.storyId === id);
  const live = dlLive(j) || edLeft > 0;
  let line = '';
  if (dlLive(j)) line = dlStateText(j!) + (j!.failed > 0 ? ` · ${t('dlFailed', { n: j!.failed })}` : '');
  else if (edLeft) {
    const eta = editEta(id);
    line = t(edRun ? 'pipeEditing' : editHeld(id) ? 'pipeEditHeld' : 'pipeEditWait', { n: edLeft }) + (eta != null ? ` · ${t('dlEta', { t: fmtDuration(eta) })}` : '');
  } else if (j) line = dlStateText(j) + (j.failed > 0 ? ` · ${t('dlFailed', { n: j.failed })}` : '');
  else line = t('pipeDone');
  const r = editStats.value[id];
  if (r?.failed) line += ` · ${t('edFailed', { n: r.failed })}`;
  const state = dlLive(j) ? j!.state : edRun ? 'running' : edLeft ? 'queued' : 'done';
  return (
    <div class={`dl-row ${state}`} data-pipe-job={id}>
      <button class="dl-open" onClick={() => (onClose(), go({ name: 'story', id }))}>
        <Cover title={name} src={st?.cover} width={40} seal="書" />
        <span class="grow" style={{ minWidth: '0px' }}>
          <b class="ellipsis">{name}</b>
          <small>{line}</small>
          {st && c && <PipeMeters rows={pipeRows(st, c)} busy={live} />}
        </span>
      </button>
      {/* đang chạy: huỷ tải + biên tập; đã xong: bỏ khỏi danh sách */}
      <button
        class="icon-btn plain"
        onClick={() => (live ? (cancelDownload(id), cancelEdit(id)) : (cancelDownload(id), dropEditStat(id)))}
        aria-label={live ? t('dlCancel') : t('dlRemove')}
      >
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}
