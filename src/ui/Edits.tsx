/** Biên tập (menu thanh trên, giống Tải xuống): các truyện đang biên tập / đang chờ, tiến độ, thời gian còn lại, huỷ. */
import { Sheet, Cover, go } from './kit';
import { Icon } from './icons';
import { t } from '../i18n';
import { stories } from '../core/library';
import { translating } from '../core/settings';
import { mtReady } from '../core/resources';
import { editStats, editPending, editEta, cancelEdit, clearEditFinished, active, lastError, maxParallel } from '../core/queue';
import { storyTitle } from './Library';
import { fmtDuration } from './Downloads';

/** Số truyện đang biên tập / chờ (huy hiệu ở menu). */
export const editActiveCount = () => Object.keys(editStats.value).filter((id) => editPending(id) > 0).length;

export function EditsSheet({ onClose }: { onClose: () => void }) {
  const rows = Object.values(editStats.value).sort((a, b) => a.at - b.at);
  const finished = rows.some((r) => !editPending(r.storyId));
  return (
    <Sheet onClose={onClose} title={t('edNav')}>
      <div class="dlq col ed-engine">
        <div class="row" style={{ gap: '8px' }}>
          <Icon name="sparkles" size={18} />
          <b class="grow">{translating() ? t('edEngineGemini') : t('edEngineMt')}</b>
        </div>
        <div class="tiny">{translating() ? t('edNoteGemini') : mtReady.value ? t('edNoteMt') : t('mtMissing')}</div>
        {!translating() && <div class="tiny ed-par">{t('edParallel', { n: maxParallel() })}</div>}
      </div>
      {lastError.value && <div class="small" style={{ color: 'var(--danger)', margin: '10px 2px 0' }}>{lastError.value}</div>}
      {rows.length === 0 ? (
        <div class="empty">{t('edEmpty')}</div>
      ) : (
        <div class="dl-list" style={{ marginTop: '12px' }}>
          {rows.map((r) => {
            const st = stories.value.find((x) => x.id === r.storyId);
            const name = st ? storyTitle(st) : r.storyId;
            const left = editPending(r.storyId);
            const total = r.done + r.failed + left;
            const running = active.value.some((a) => a.storyId === r.storyId);
            const cur = active.value.find((a) => a.storyId === r.storyId);
            const eta = editEta(r.storyId);
            const state = running ? t('edRunning', { a: r.done, b: total }) : left ? t('edQueued', { a: r.done, b: total }) : t('edDone', { a: r.done, b: total });
            const pct = ((r.done + (cur?.progress || 0)) / Math.max(1, total)) * 100;
            return (
              <div class={`dl-row ${running ? 'running' : left ? 'queued' : 'done'}`} key={r.storyId}>
                <button class="dl-open" onClick={() => (onClose(), go({ name: 'story', id: r.storyId }))}>
                  <Cover title={name} src={st?.cover} width={40} seal="書" />
                  <span class="grow" style={{ minWidth: '0px' }}>
                    <b class="ellipsis">{name}</b>
                    <small>
                      {state}
                      {eta != null && ` · ${t('dlEta', { t: fmtDuration(eta) })}`}
                      {r.failed > 0 && ` · ${t('edFailed', { n: r.failed })}`}
                    </small>
                    <span class="progress" style={{ marginTop: '6px' }}>
                      <i style={{ width: `${Math.round(pct)}%` }} />
                    </span>
                  </span>
                </button>
                {left > 0 && (
                  <button class="icon-btn plain" onClick={() => cancelEdit(r.storyId)} aria-label={t('dlCancel')}>
                    <Icon name="close" size={18} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {finished && (
        <button class="btn btn-ghost btn-block" style={{ marginTop: '12px' }} onClick={clearEditFinished}>
          {t('dlClear')}
        </button>
      )}
    </Sheet>
  );
}
