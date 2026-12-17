/** Phân tích Names (menu thanh trên, giống Tải xuống / Biên tập): truyện đang phân tích / chờ, tiến độ, kết quả tự lưu, huỷ. */
import { useState } from 'preact/hooks';
import { Sheet, Cover, go } from './kit';
import { Icon } from './icons';
import { t } from '../i18n';
import { stories } from '../core/library';
import { lacReady } from '../core/resources';
import { nerJobs, cancelNer, clearNerFinished, type NerJob } from '../core/nerJobs';
import { storyTitle } from './Library';
import { NerSheet } from './NerSheet';

function stateText(j: NerJob): string {
  if (j.state === 'running') return t('nerJobRunning', { a: j.done, b: j.total });
  if (j.state === 'queued') return t('nerJobQueued');
  if (j.state === 'error') return t('nerJobError', { e: j.error || '' });
  return t('nerJobDone', { n: j.saved || 0, s: j.skipped || 0, c: j.chapters || 0 });
}

export function NerJobsSheet({ onClose }: { onClose: () => void }) {
  const [review, setReview] = useState('');
  const rows = Object.values(nerJobs.value).sort((a, b) => a.at - b.at);
  const finished = rows.some((r) => r.state === 'done' || r.state === 'error');
  const reviewStory = review ? stories.value.find((x) => x.id === review) : undefined;
  return (
    <Sheet onClose={onClose} title={t('analyzeNames')}>
      <div class="dlq col">
        <div class="row" style={{ gap: '8px' }}>
          <Icon name="userSearch" size={18} />
          <b class="grow">{t('nerJobHead')}</b>
        </div>
        <div class="tiny">{lacReady.value ? t('nerJobNote') : t('nerNeedModel')}</div>
      </div>
      {rows.length === 0 ? (
        <div class="empty">{t('nerJobEmpty')}</div>
      ) : (
        <div class="dl-list" style={{ marginTop: '12px' }}>
          {rows.map((r) => {
            const st = stories.value.find((x) => x.id === r.storyId);
            const name = st ? storyTitle(st) : r.storyId;
            const live = r.state === 'queued' || r.state === 'running';
            const pct = r.state === 'done' ? 100 : (r.done / Math.max(1, r.total)) * 100;
            return (
              <div class={`dl-row ${r.state}`} key={r.storyId} data-ner-job={r.storyId}>
                <button class="dl-open" onClick={() => (onClose(), go({ name: 'story', id: r.storyId }))}>
                  <Cover title={name} src={st?.cover} width={40} seal="書" />
                  <span class="grow" style={{ minWidth: '0px' }}>
                    <b class="ellipsis">{name}</b>
                    <small>{stateText(r)}</small>
                    {live && (
                      <span class="progress" style={{ marginTop: '6px' }}>
                        <i style={{ width: `${Math.round(pct)}%` }} />
                      </span>
                    )}
                  </span>
                </button>
                {r.state === 'done' && st && (
                  <button class="icon-btn plain" onClick={() => setReview(r.storyId)} aria-label={t('nerJobReview')} title={t('nerJobReview')}>
                    <Icon name="pen" size={18} />
                  </button>
                )}
                {live && (
                  <button class="icon-btn plain" onClick={() => cancelNer(r.storyId)} aria-label={t('dlCancel')}>
                    <Icon name="close" size={18} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {finished && (
        <button class="btn btn-ghost btn-block" style={{ marginTop: '12px' }} onClick={clearNerFinished}>
          {t('dlClear')}
        </button>
      )}
      {reviewStory && <NerSheet story={reviewStory} autoRun onClose={() => setReview('')} />}
    </Sheet>
  );
}
