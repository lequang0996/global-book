import { useSecureScreen } from '../core/guard';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { t, lang } from '../i18n';
import { Icon } from './icons';
import { go, toast, Sheet, confirmBox, TextInput } from './kit';
import { putNames, deleteNames, type Story } from '../core/db';
import { settings, patchSettings } from '../core/settings';
import { lacReady } from '../core/resources';
import { analyzeStory, NER_TYPES, type NameCandidate, type NamesResult, type NerType } from '../core/ner/analyze';

const PAGE = 120;
export const typeLabel = (x: string) => (x === 'PER' ? t('nerPer') : x === 'LOC' ? t('nerLoc') : t('nerOrg'));

/**
 * Phân tích tên (LAC). positions bỏ trống = CẢ TRUYỆN (mở từ trang truyện);
 * truyền vị trí chương = chỉ các chương đó (mở từ trình đọc).
 * Tên được chọn lưu vào TỪ ĐIỂN RIÊNG của truyện (Hán Việt + pinyin không dấu cho ngôn ngữ khác).
 */
export function NerSheet({ story, onClose, positions, autoRun = false, onSaved }: { story: Story; onClose: () => void; positions?: number[]; autoRun?: boolean; onSaved?: () => void }) {
  useSecureScreen(); // không cho chụp / quay màn hình danh sách tên của truyện
  const [prog, setProg] = useState<{ phase: string; done: number; total: number } | null>(null);
  const [res, setRes] = useState<NamesResult | null>(null);
  const [cands, setCands] = useState<NameCandidate[]>([]);
  const [q, setQ] = useState('');
  const [hideExisting, setHideExisting] = useState(false);
  const [onlySplit, setOnlySplit] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [cancel] = useState({ cancelled: false });
  const s = settings.value;
  const types = NER_TYPES.filter((x) => (s.nerTypes?.length ? s.nerTypes : NER_TYPES).includes(x));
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
      setLimit(PAGE);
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
      if (hideExisting && c.exists !== null) return;
      if (onlySplit && !c.split && !c.common) return;
      if (qq && !`${c.han} ${c.vi} ${c.pinyin} ${typeLabel(c.type)} ${c.current}`.toLowerCase().includes(qq)) return;
      out.push(i);
    });
    return out;
  }, [cands, q, hideExisting, onlySplit]);
  // đếm theo mục từ điển (khoá giản thể): 鍾粹宮 và 鐘粹宮 là một mục, khớp với số tên trong Từ điển riêng
  const nExist = new Set(cands.filter((c) => c.exists !== null).map((c) => c.dictKey)).size;
  const nNew = new Set(cands.filter((c) => c.exists === null).map((c) => c.dictKey)).size;
  const nSplit = cands.filter((c) => c.split || c.common).length;
  const checked = visible.filter((i) => cands[i].checked);
  /** Tên đang tích mà đã có trong từ điển riêng: có thể xoá khỏi từ điển. */
  const delPick = checked.map((i) => cands[i]).filter((c) => c.exists !== null);
  /** Xoá các tên đã tích khỏi từ điển riêng (tự lưu có thể dùng chữ gốc hoặc giản thể làm khoá: xoá cả hai). */
  const removePicked = async () => {
    const n = delPick.length;
    if (!n || !(await confirmBox(t('nerDelPickedConfirm', { n: n.toLocaleString(lang.value) }), { danger: true, okText: t('delete') }))) return;
    const gone = new Set(delPick.map((c) => c.han));
    await deleteNames(story.id, delPick.flatMap((c) => [c.han, c.dictKey]));
    setCands((l) => l.map((c) => (gone.has(c.han) ? { ...c, exists: null, checked: false } : c)));
    toast(t('nerWiped', { n: n.toLocaleString(lang.value) }));
    onSaved?.();
  };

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
    await putNames([...byKey.values()].map((c) => ({ storyId: story.id, han: c.dictKey, vi: c.vi.trim(), pinyin: c.pinyin.trim(), type: c.type, count: c.count })));
    toast(t('nerSaved', { n: byKey.size }));
    onSaved?.();
    onClose();
  };
  const toggleType = (x: NerType) => {
    const cur = new Set(types);
    cur.has(x) ? cur.delete(x) : cur.add(x);
    if (cur.size) patchSettings({ nerTypes: NER_TYPES.filter((y) => cur.has(y)) });
  };
  const num = (key: 'nerMinLen' | 'nerMaxLen' | 'nerMinFreq', label: string, min: number, max?: number) => (
    <label class="ner-num">
      <span>{label}</span>
      <input class="input" type="number" inputMode="numeric" min={min} max={max} value={s[key]} onInput={(e) => patchSettings({ [key]: Math.max(min, +(e.target as HTMLInputElement).value || min) } as any)} />
    </label>
  );

  const scope = !res
    ? ''
    : positions
      ? res.first === res.last
        ? t('nerScopeOne', { a: res.first + 1 })
        : t('nerScopeRange', { a: res.first + 1, b: res.last + 1 })
      : t('nerScopeRange', { a: 1, b: res.chapters });
  const pct = prog ? (prog.phase === 'build' ? 100 : Math.round((prog.done / Math.max(1, prog.total)) * 100)) : 0;

  return (
    <Sheet onClose={onClose} title={t('nerTitle')} wide={!!res}>
      {!lacReady.value && (
        <div class="notice" style={{ marginBottom: '12px' }}>
          <Icon name="download" />
          <div class="grow">
            {t('nerNeedModel')}{' '}
            <button class="btn btn-sm btn-gold" style={{ marginTop: '8px' }} onClick={() => go({ name: 'resources' })}>
              {t('resTitle')}
            </button>
          </div>
        </div>
      )}

      {!res && (
        <div class="ner-setup">
          <p class="small faint">{positions ? t('nerChapterHint', { n: positions.length }) : t('nerFullHint', { n: story.chapterCount })}</p>
          <div class="ner-nums">
            {num('nerMinLen', t('nerMinLen'), 1, 8)}
            {num('nerMaxLen', t('nerMaxLen'), 1, 8)}
            {num('nerMinFreq', t('nerMinFreq'), 1)}
          </div>
          <div class="ner-types">
            {NER_TYPES.map((x) => (
              <button key={x} class={`ner-type ${types.includes(x) ? 'on' : ''}`} onClick={() => toggleType(x)} aria-pressed={types.includes(x)}>
                <Icon name="check" size={13} stroke={3} /> {typeLabel(x)}
              </button>
            ))}
          </div>
          {prog ? (
            <div class="ner-prog">
              <div class="row small" style={{ justifyContent: 'space-between' }}>
                <span>{prog.phase === 'build' ? t('nerBuilding') : t('nerRunning', { d: prog.done, t: prog.total })}</span>
                <b>{pct}%</b>
              </div>
              <div class="progress">
                <i style={{ width: `${pct}%` }} />
              </div>
            </div>
          ) : (
            <button class="btn btn-primary btn-block" onClick={run} disabled={!lacReady.value}>
              <Icon name="userSearch" size={19} /> {t('nerRun')}
            </button>
          )}
        </div>
      )}

      {res && (
        <div class="ner-result">
          <div class="ner-stats">
            <div>
              <b>{res.chapters}</b>
              <span>{t('nerStatChapters')}</span>
            </div>
            <div>
              <b>{cands.length}</b>
              <span>{t('nerStatNames')}</span>
            </div>
            <div>
              <b>{nNew}</b>
              <span>{t('nerStatNew')}</span>
            </div>
            <div>
              <b>{nExist}</b>
              <span>{t('nerStatExisting')}</span>
            </div>
          </div>
          <div class="tiny faint ner-scope">
            {scope} · {t('nerLenFreq', { a: Math.min(s.nerMinLen, s.nerMaxLen), b: Math.max(s.nerMinLen, s.nerMaxLen), c: s.nerMinFreq })} · {types.map(typeLabel).join(', ')}
            {res.cached > 0 && ` · ${t('nerCached', { n: res.cached })}`}
            {res.skipped > 0 && ` · ${t('nerSkipped', { n: res.skipped })}`}
          </div>

          {cands.length === 0 ? (
            <div class="empty">{t('nerEmpty')}</div>
          ) : (
            <>
              <div class="ner-tools">
                <div class="search grow">
                  <Icon name="search" size={18} />
                  <TextInput class="input" value={q} placeholder={t('nerFilter')} onInput={(e) => (setQ((e.target as HTMLInputElement).value), setLimit(PAGE))} />
                </div>
                {nExist > 0 && (
                  <button class={`ner-type ${hideExisting ? 'on' : ''}`} onClick={() => setHideExisting(!hideExisting)}>
                    <Icon name="check" size={13} stroke={3} /> {t('nerHideExisting', { n: nExist })}
                  </button>
                )}
                {nSplit > 0 && (
                  <button class={`ner-type warn ${onlySplit ? 'on' : ''}`} onClick={() => (setOnlySplit(!onlySplit), setLimit(PAGE))} aria-pressed={onlySplit}>
                    <Icon name="check" size={13} stroke={3} /> {t('nerOnlySplit', { n: nSplit })}
                  </button>
                )}
              </div>
              {nSplit > 0 && <p class="tiny faint ner-split-note">{t('nerSplitNote')}</p>}
              {delPick.length > 0 && (
                <button class="btn btn-ghost btn-sm ner-wipe" onClick={removePicked}>
                  <Icon name="trash" size={15} /> {t('nerDelPicked', { n: delPick.length.toLocaleString(lang.value) })}
                </button>
              )}


              <div class="ner-table">
                <div class="ner-head">
                  <span />
                  <span>{t('nerColName')}</span>
                  <span>{t('hanviet')}</span>
                  <span>{t('nerColPinyin')}</span>
                  <span class="r">{t('nerColCount')}</span>
                  <span>{t('nerColType')}</span>
                </div>
                {visible.slice(0, limit).map((i) => {
                  const c = cands[i];
                  return (
                    <div class={`ner-row ${c.checked ? 'on' : ''}`} key={c.han}>
                      <button class={`check ${c.checked ? 'on' : ''}`} onClick={() => upd(i, { checked: !c.checked })} aria-label={c.han} aria-pressed={c.checked}>
                        <Icon name="check" size={14} stroke={3} />
                      </button>
                      <span class="ner-han">{c.han}</span>
                      <TextInput class="ner-in" value={c.vi} aria-label={t('hanviet')} onInput={(e) => upd(i, { vi: (e.target as HTMLInputElement).value })} />
                      <input class="ner-in py" value={c.pinyin} aria-label={t('nerColPinyin')} onInput={(e) => upd(i, { pinyin: (e.target as HTMLInputElement).value })} />
                      <span class="ner-count">{c.count.toLocaleString(lang.value)}</span>
                      <span class={`ner-badge t-${c.type}`}>{typeLabel(c.type)}</span>
                      <div class="ner-sub">
                        {c.current && c.current !== c.vi && <span>{t('nerCurrent', { v: c.current })}</span>}
                        {c.exists !== null && <span class="ok">{t('nerInStory', { v: c.exists })}</span>}
                        {c.exists === null && c.inNames && <span>{t('nerInNames', { v: c.inNames })}</span>}
                        {c.split && <span class="warn">{t('nerSplit', { y: c.split })}</span>}
                        {c.common && <span class="warn">{t('nerCommon', { m: c.common })}</span>}
                        {!c.complete && <span class="warn">{t('nerIncomplete')}</span>}
                        {c.sample && <span class="ctx">{c.sample}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
              {visible.length > limit && (
                <button class="btn btn-ghost btn-block" style={{ marginTop: '8px' }} onClick={() => setLimit(limit + PAGE * 3)}>
                  {t('nerShowMore', { n: visible.length - limit })}
                </button>
              )}

              <div class="ner-actions">
                <div class="ner-bar">
                  <button class="ner-all" onClick={() => setAll(checked.length < visible.length)} aria-pressed={checked.length === visible.length}>
                    <span class={`check ${checked.length === visible.length ? 'on' : checked.length ? 'some' : ''}`}>
                      <Icon name="check" size={14} stroke={3} />
                    </span>
                    <span class="ner-all-t">
                      <b>{t('nerSelectAll')}</b>
                      <small>{t('nerSelected', { n: checked.length.toLocaleString(lang.value), total: visible.length.toLocaleString(lang.value) })}</small>
                    </span>
                  </button>
                </div>
                <button class="btn btn-primary btn-block" onClick={save} disabled={!checked.length}>
                  {checked.length ? t('nerAdd', { n: checked.length.toLocaleString(lang.value) }) : t('nerAddNone')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
