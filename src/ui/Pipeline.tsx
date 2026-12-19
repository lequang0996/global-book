/**
 * "Tải xuống" gộp 3 bước (tải chương -> phân tích Names -> biên tập): số chương x/y của từng bước, cùng một kiểu
 * ở trang truyện và ở menu Tải xuống.
 */
import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icons';
import { t, lang } from '../i18n';
import { listChapters, textCount, type Story } from '../core/db';
import { dlJobs, dlDone, isDownloaded } from '../core/download';
import { doneTick, nerTick, editPending } from '../core/queue';
import { nerAnalyzedCount } from '../core/ner/analyze';
import { canEdit, translating, trKind, readingLang } from '../core/settings';
import { langInfo } from '../core/langs';
import { userEditable } from '../core/text';

export interface PipeCounts {
  total: number;
  /** số chương biên tập / dịch được: mọi chương trừ thông báo không có số của tác giả (`userEditable`), khớp với hàng biên tập */
  edTotal: number;
  dl: number;
  ner: number;
  ed: number;
  /** số chương đã dịch sang ngôn ngữ đọc (chỉ khi đọc ngôn ngữ khác tiếng Việt) */
  tr: number;
}

/** Đếm chương đã tải / đã phân tích Names / đã biên tập; đếm lại khi có chương tải xong, biên tập xong. */
export function usePipeCounts(storyId: string): PipeCounts | null {
  const [c, setC] = useState<PipeCounts | null>(null);
  const job = dlJobs.value[storyId];
  const dd = dlDone.value[storyId]?.size ?? 0;
  const tick = doneTick.value + nerTick.value;
  const pending = editPending(storyId);
  useEffect(() => {
    let live = true;
    const run = async () => {
      const chs = await listChapters(storyId);
      const ner = await nerAnalyzedCount(storyId);
      const tr = translating() ? await textCount(storyId, trKind()) : 0;
      const ok = chs.filter(userEditable);
      if (live) setC({ total: chs.length, edTotal: ok.length, dl: chs.filter((x) => isDownloaded(x)).length, ner, ed: ok.filter((x) => x.edited).length, tr });
    };
    const h = setTimeout(() => void run(), c ? 300 : 0); // gộp nhiều sự kiện liền nhau thành một lần đếm
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [storyId, job?.done, job?.state, dd, tick, pending, readingLang()]);
  return c;
}

export interface PipeRow {
  key: 'dl' | 'ner' | 'ed' | 'tr';
  a: number;
  b: number;
  /** tên bước riêng (bước dịch: "Dịch · English") */
  label?: string;
}

/** Các bước có trong luồng của một truyện: truyện online có bước tải; truyện Trung có Names + biên tập. */
export function pipeRows(story: Story, c: PipeCounts, withTr = true): PipeRow[] {
  const web = story.kind === 'web';
  const rows: PipeRow[] = [];
  if (web) rows.push({ key: 'dl', a: c.dl, b: c.total });
  if (story.lang === 'zh') rows.push({ key: 'ner', a: Math.min(c.ner, web ? c.dl : c.total), b: web ? c.dl : c.total });
  if (canEdit(story)) rows.push({ key: 'ed', a: c.ed, b: c.edTotal });
  // đọc ngôn ngữ khác tiếng Việt: Tải xuống còn dịch bản biên tập sang ngôn ngữ đọc
  if (withTr && canEdit(story) && translating()) rows.push({ key: 'tr', a: Math.min(c.tr, c.edTotal), b: c.edTotal, label: trLabel(readingLang()) });
  return rows;
}

export const trLabel = (code: string) => langInfo(code).native;

const ICON = { dl: 'download', ner: 'userSearch', ed: 'sparkles', tr: 'globe' } as const;
const LABEL = { dl: 'pipeDl', ner: 'pipeNer', ed: 'pipeEd', tr: 'pipeEd' } as const;

/** Thanh tiến độ từng bước: biểu tượng, tên bước, thanh mảnh, số x/y (xong thì màu vàng). */
export function PipeMeters({ rows, busy }: { rows: PipeRow[]; busy?: boolean }) {
  return (
    <span class="pipe-meters">
      {rows.map((r) => {
        const full = r.b > 0 && r.a >= r.b;
        const pct = r.b ? Math.min(100, Math.round((r.a / r.b) * 100)) : 0;
        return (
          <span class={`pipe-row${full ? ' full' : ''}${busy && !full ? ' busy' : ''}`} key={r.key} data-pipe={r.key} data-count={`${r.a}/${r.b}`}>
            <Icon name={full ? 'check' : ICON[r.key]} size={14} stroke={full ? 3 : 2} />
            <span class="pipe-name">{r.label || t(LABEL[r.key])}</span>
            <span class="act-bar">
              <i style={{ width: `${pct}%` }} />
            </span>
            <span class="act-num">
              <b>{r.a.toLocaleString(lang.value)}</b>
              {' / '}
              <em>{r.b.toLocaleString(lang.value)}</em>
            </span>
          </span>
        );
      })}
    </span>
  );
}
