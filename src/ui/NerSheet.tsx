import { useEffect, useMemo, useState } from 'preact/hooks';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { t } from '../i18n';
import { Icon } from './icons';
import { go, toast, Sheet } from './kit';
import { putNames, type Story } from '../core/db';
import { settings, patchSettings } from '../core/settings';
import { lacReady } from '../core/resources';
import { analyzeStory, exportFileName, exportNames, NER_TYPES, type NameCandidate, type NamesResult, type NerType } from '../core/ner/analyze';
import { isNative } from '../core/platform';

const PAGE = 150;
const typeLabel = (x: string) => (x === 'PER' ? t('nerPer') : x === 'LOC' ? t('nerLoc') : t('nerOrg'));

/**
 * Phân tích tên (LAC). positions bỏ trống = CẢ TRUYỆN (mở từ trang truyện);
 * truyền vị trí chương = chỉ các chương đó (mở từ trình đọc).
 */
export function NerSheet({ story, onClose, positions, autoRun = false, onSaved }: { story: Story; onClose: () => void; positions?: number[]; autoRun?: boolean; onSaved?: () => void }) {
  const [prog, setProg] = useState<{ phase: string; done: number; total: number } | null>(null);
  const [res, setRes] = useState<NamesResult | null>(null);
  const [cands, setCands] = useState<NameCandidate[]>([]);
  const [q, setQ] = useState('');
  const [showExisting, setShowExisting] = useState(true);
  const [limit, setLimit] = useState(PAGE);
  const [cancel] = useState({ cancelled: false });
  const s = settings.value;
  useEffect(() => () => void (cancel.cancelled = true), []);
  useEffect(() => {
    if (autoRun && lacReady.value) void run();
  }, []);

  const run = async () => {
    setProg({ phase: 'lac', done: 0, total: positions?.length || story.chapterCount || 1 });
    try {
      const r = await analyzeStory(story, { positions, onProgress: (p) => setProg(p), cancel });
      setRes(r);
      setCands(r.candidates);
    } catch (e) {
      const m = (e as Error).message;
      if (m !== 'cancelled') toast(m === 'LAC_MISSING' ? t('nerNeedModel') : m);
    } finally {
      setProg(null);
    }
  };

  const visible = useMemo(() => {
    const qq = q.trim().toLowerCase();
    const out: number[] = [];
    cands.forEach((c, i) => {
      if (c.exists !== null && !showExisting) return;
      if (qq && !`${c.han} ${c.vi} ${typeLabel(c.type)} ${c.current}`.toLowerCase().includes(qq)) return;
      out.push(i);
    });
    return out;
  }, [cands, q, showExisting]);
  const nExist = cands.filter((c) => c.exists !== null).length;
  const checked = visible.filter((i) => cands[i].checked);

  const upd = (i: number, p: Partial<NameCandidate>) => setCands((l) => l.map((c, j) => (j === i ? { ...c, ...p } : c)));
  const setAll = (on: boolean) => {
    const vis = new Set(visible);
    setCands((l) => l.map((c, j) => (vis.has(j) ? { ...c, checked: on } : c)));
  };
  const save = async () => {
    const pick = checked.map((i) => cands[i]);
    if (pick.some((c) => !c.vi.trim() || c.vi.includes('='))) return toast(t('nerBadValue'));
    const byKey = new Map<string, NameCandidate>();
    for (const c of pick) if (!byKey.has(c.dictKey)) byKey.set(c.dictKey, c);
    await putNames([...byKey.values()].map((c) => ({ storyId: story.id, han: c.dictKey, vi: c.vi.trim(), pinyin: c.pinyin, type: c.type, count: c.count })));
    toast(t('nerSaved', { n: byKey.size }));
    onSaved?.();
    onClose();
  };
  const exportTxt = async () => {
    const text = exportNames(cands);
    const name = exportFileName(story);
    try {
      if (isNative) {
        const r = await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
        await Share.share({ title: name, url: r.uri, dialogTitle: t('nerExportTxt') });
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      }
      toast(t('nerExported', { n: text ? text.split('\n').length : 0 }));
    } catch (e) {
      if (!/cancel/i.test(String((e as Error).message))) toast((e as Error).message);
    }
  };
  const toggleType = (x: NerType) => {
    const cur = new Set(s.nerTypes?.length ? s.nerTypes : NER_TYPES);
    cur.has(x) ? cur.delete(x) : cur.add(x);
    if (cur.size) patchSettings({ nerTypes: NER_TYPES.filter((y) => cur.has(y)) });
  };

  const scope = !res
    ? ''
    : positions
      ? res.first === res.last
        ? t('nerScopeOne', { a: res.first + 1 })
        : t('nerScopeRange', { a: res.first + 1, b: res.last + 1 })
      : t('nerScopeRange', { a: 1, b: res.chapters });
  const types = NER_TYPES.filter((x) => (s.nerTypes?.length ? s.nerTypes : NER_TYPES).includes(x));

  return (
    <Sheet onClose={onClose} title={t('nerTitle')} wide>
      {!lacReady.value && (
        <div class="notice" style={{ marginBottom: 12 }}>
          <Icon name="download" />
          <div class="grow">
            {t('nerNeedModel')}{' '}
            <button class="btn btn-sm btn-gold" style={{ marginTop: 8 }} onClick={() => go({ name: 'resources' })}>
              {t('resTitle')}
            </button>
          </div>
        </div>
      )}
      {!res && (
        <div class="stack">
          <div class="small faint">{positions ? t('nerChapterHint', { n: positions.length }) : t('nerFullHint', { n: story.chapterCount })}</div>
          <div class="row wrap small">
            <label class="row" style={{ gap: 6 }}>
              {t('nerMinLen')}
              <input class="input" type="number" min={1} max={8} style={{ width: 64 }} value={s.nerMinLen} onInput={(e) => patchSettings({ nerMinLen: +(e.target as HTMLInputElement).value || 2 })} />
            </label>
            <label class="row" style={{ gap: 6 }}>
              {t('nerMaxLen')}
              <input class="input" type="number" min={1} max={8} style={{ width: 64 }} value={s.nerMaxLen} onInput={(e) => patchSettings({ nerMaxLen: +(e.target as HTMLInputElement).value || 5 })} />
            </label>
            <label class="row" style={{ gap: 6 }}>
              {t('nerMinFreq')}
              <input class="input" type="number" min={1} style={{ width: 64 }} value={s.nerMinFreq} onInput={(e) => patchSettings({ nerMinFreq: +(e.target as HTMLInputElement).value || 2 })} />
            </label>
          </div>
          <div class="chips">
            {NER_TYPES.map((x) => (
              <button key={x} class={`chip-btn ${types.includes(x) ? 'on' : ''}`} onClick={() => toggleType(x)}>
                {typeLabel(x)}
              </button>
            ))}
          </div>
          {prog ? (
            <div>
              <div class="row small" style={{ marginBottom: 8 }}>
                <div class="spinner" /> {prog.phase === 'build' ? t('nerBuilding') : t('nerRunning', { d: prog.done, t: prog.total })}
              </div>
              <div class="progress">
                <i style={{ width: `${prog.phase === 'build' ? 100 : (prog.done / Math.max(1, prog.total)) * 100}%` }} />
              </div>
            </div>
          ) : (
            <button class="btn btn-primary" onClick={run} disabled={!lacReady.value}>
              <Icon name="userSearch" size={19} /> {t('nerRun')}
            </button>
          )}
        </div>
      )}
      {res && (
        <div class="ner-result">
          <div class="small faint">
            {t('nerSummary', { scope, a: Math.min(s.nerMinLen, s.nerMaxLen), b: Math.max(s.nerMinLen, s.nerMaxLen), c: s.nerMinFreq, types: types.map(typeLabel).join(', '), n: cands.length, nNew: cands.length - nExist, nExist })}
            {res.cached > 0 && ` · ${t('nerCached', { n: res.cached })}`}
            {res.skipped > 0 && ` · ${t('nerSkipped', { n: res.skipped })}`}
          </div>
          {cands.length === 0 ? (
            <div class="empty">{t('nerEmpty')}</div>
          ) : (
            <>
              <div class="row wrap" style={{ gap: 8, margin: '10px 0' }}>
                <div class="search grow">
                  <Icon name="search" size={18} />
                  <input class="input" value={q} placeholder={t('nerFilter')} onInput={(e) => (setQ((e.target as HTMLInputElement).value), setLimit(PAGE))} />
                </div>
                {nExist > 0 && (
                  <label class="row small" style={{ gap: 6 }}>
                    <input type="checkbox" checked={showExisting} onChange={(e) => setShowExisting((e.target as HTMLInputElement).checked)} />
                    {t('nerShowExisting', { n: nExist })}
                  </label>
                )}
              </div>
              <div class="ner-list">
                {visible.slice(0, limit).map((i) => {
                  const c = cands[i];
                  return (
                    <div class="name-row" key={c.han}>
                      <button class={`check ${c.checked ? 'on' : ''}`} onClick={() => upd(i, { checked: !c.checked })} aria-label={c.han}>
                        <Icon name="check" size={14} stroke={3} />
                      </button>
                      <div class="stack" style={{ gap: 4, minWidth: 0 }}>
                        <div class="row wrap" style={{ gap: 8 }}>
                          <span class="han">{c.han}</span>
                          <input class="input ner-vi" value={c.vi} aria-label={t('hanviet')} onInput={(e) => upd(i, { vi: (e.target as HTMLInputElement).value })} />
                        </div>
                        <div class="tiny faint ner-meta">
                          <b>{c.count}</b> · {typeLabel(c.type)} · {t('nerCurrent', { v: c.current })}
                          {c.exists !== null && <span class="ok"> · {t('nerExistsIn', { v: c.exists })}</span>}
                          {!c.complete && <span class="warn"> · {t('nerIncomplete')}</span>}
                        </div>
                        {c.sample && <div class="tiny faint ner-ctx">{c.sample}</div>}
                      </div>
                    </div>
                  );
                })}
              </div>
              {visible.length > limit && (
                <button class="btn btn-ghost btn-block" onClick={() => setLimit(limit + PAGE * 2)}>
                  {t('nerShowMore', { n: visible.length - limit })}
                </button>
              )}
              <div class="ner-actions">
                <button class="btn btn-sm" onClick={() => setAll(true)}>{t('nerSelectAll')}</button>
                <button class="btn btn-sm" onClick={() => setAll(false)}>{t('nerSelectNone')}</button>
                <button class="btn btn-sm" onClick={exportTxt}>
                  <Icon name="download" size={16} /> {t('nerExportTxt')}
                </button>
                <button class="btn btn-sm btn-primary grow" onClick={save} disabled={!checked.length}>
                  {checked.length ? t('nerAdd', { n: checked.length }) : t('nerAddNone')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
