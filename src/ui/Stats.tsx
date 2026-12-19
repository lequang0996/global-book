import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon } from './icons';
import { Cover, Sheet, go } from './kit';
import { storyTitle } from './Library';
import { fmtDuration } from './Downloads';
import { stories } from '../core/library';
import { isPremium } from '../core/settings';
import { getStat, statTick, type StoryStat } from '../core/stats';

interface Row {
  id: string;
  st: StoryStat;
}

const fmtTime = (ms: number) => (ms < 60_000 ? (ms > 0 ? t('etaUnder1') : t('statsNone')) : fmtDuration(ms));

/** Menu thanh trên → "Thống kê": thời gian đọc + nghe và số chương đã đọc của từng truyện (gói Plus / Pro / Ultimate). */
export function StatsSheet({ onClose }: { onClose: () => void }) {
  const open = isPremium();
  const [rows, setRows] = useState<Row[] | null>(null);
  const tick = statTick.value;
  useEffect(() => {
    if (!open) return;
    void (async () => {
      const out: Row[] = [];
      for (const s of stories.value) {
        const st = await getStat(s.id);
        if (st.ms > 0 || st.read.length) out.push({ id: s.id, st });
      }
      out.sort((a, b) => b.st.ms - a.st.ms || b.st.read.length - a.st.read.length);
      setRows(out);
    })();
  }, [open, tick, stories.value.length]);

  if (!open)
    return (
      <Sheet onClose={onClose} title={t('statsNav')}>
        <div class="stats-lock">
          <span class="stats-lock-ic">
            <Icon name="lock" size={26} />
          </span>
          <p>{t('statsLocked')}</p>
          <button class="btn btn-primary btn-block" onClick={() => (onClose(), go({ name: 'premium' }))}>
            <Icon name="crown" size={18} /> {t('statsUpgrade')}
          </button>
        </div>
      </Sheet>
    );

  const total = (rows || []).reduce((a, r) => a + r.st.ms, 0);
  const chapters = (rows || []).reduce((a, r) => a + r.st.read.length, 0);
  return (
    <Sheet onClose={onClose} title={t('statsNav')}>
      <div class="stats-total" data-stats-total={total}>
        <span class="stats-total-ic">
          <Icon name="timer" size={24} />
        </span>
        <span class="grow">
          <small>{t('statsTotal')}</small>
          <b>{fmtTime(total)}</b>
          <small>
            {t('statsStories', { n: rows?.length ?? 0 })} · {t('statsChaptersRead', { n: chapters })}
          </small>
        </span>
      </div>
      {rows && !rows.length ? (
        <div class="empty">{t('statsEmpty')}</div>
      ) : (
        <div class="dl-list">
          {(rows || []).map(({ id, st }) => {
            const s = stories.value.find((x) => x.id === id);
            if (!s) return null;
            const name = storyTitle(s);
            const of = Math.max(s.chapterCount, st.read.length);
            return (
              <div class="dl-row" key={id} data-stat={id}>
                <button class="dl-open" onClick={() => (onClose(), go({ name: 'story', id }))}>
                  <Cover title={name} src={s.cover} width={40} seal={s.lang === 'zh' ? '書' : '✦'} />
                  <span class="grow" style={{ minWidth: '0px' }}>
                    <b class="ellipsis">{name}</b>
                    <small class="stats-line">
                      <Icon name="timer" size={13} /> <b>{fmtTime(st.ms)}</b> · {t('statsReadOf', { a: st.read.length, b: of })}
                    </small>
                    <span class="progress">
                      <i style={{ width: `${Math.round((st.read.length / Math.max(1, of)) * 100)}%` }} />
                    </span>
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div class="small faint center" style={{ margin: '12px 4px 2px' }}>
        {t('statsNote')}
      </div>
    </Sheet>
  );
}
