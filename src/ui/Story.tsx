import { useEffect, useMemo, useState } from 'preact/hooks';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { t } from '../i18n';
import { Icon } from './icons';
import { Cover, back, go, toast, confirmBox, Sheet, Seg, Switch } from './kit';
import { storyTitle } from './Library';
import { getStory, listChapters, deleteStory, listNames, putNames, deleteName, type Chapter, type Story as S, type StoryName } from '../core/db';
import { checkNewChapters, collectExport, refreshStories, fillViTitles, ensureIntro } from '../core/library';
import { buildEpub, bytesToBase64 } from '../core/epubWrite';
import { enqueue, doneTick } from '../core/queue';
import { readingLang, settings, patchSettings, isPro } from '../core/settings';
import { lacReady } from '../core/resources';
import { analyzeStory, type NameCandidate } from '../core/ner/analyze';
import { safeName } from '../core/text';
import { isNative } from '../core/platform';

export function StoryPage({ id }: { id: string }) {
  const [story, setStory] = useState<S | null>(null);
  const [chs, setChs] = useState<Chapter[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [sheet, setSheet] = useState<'' | 'ner' | 'dict' | 'export'>('');
  const tick = doneTick.value;

  const load = async () => {
    const s = await getStory(id);
    if (!s) return back();
    setStory(s);
    void ensureIntro(s).then((s2) => s2 !== s && setStory(s2));
    const list = await listChapters(id);
    setChs(list);
    if (s.lang === 'zh' && list.some((c) => !c.viTitle)) {
      await fillViTitles(s, list);
      setChs([...(await listChapters(id))]);
    }
  };
  useEffect(() => {
    void load();
  }, [id, tick]);

  const filtered = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return chs;
    return chs.filter((c) => `${c.number} ${c.title} ${c.viTitle}`.toLowerCase().includes(k));
  }, [chs, q]);

  if (!story) return <div class="page" />;
  const title = storyTitle(story);
  const edited = chs.filter((c) => c.edited).length;

  const onCheckNew = async () => {
    setBusy('new');
    try {
      const n = await checkNewChapters(story);
      toast(n ? t('newChapters', { n }) : t('noNewChapters'));
      await load();
    } catch (e) {
      toast(t('importFailed', { e: (e as Error).message }));
    } finally {
      setBusy('');
    }
  };
  const onEditAll = async () => {
    const todo = chs.filter((c) => !c.edited);
    if (!todo.length) return;
    if (!(await confirmBox(t('editAllConfirm', { n: todo.length })))) return;
    const kind = readingLang() === 'en' ? 'tr:en' : 'edit';
    enqueue(todo.map((c) => ({ storyId: story.id, idx: c.idx, kind })));
  };
  const onDelete = async () => {
    if (!(await confirmBox(t('deleteStoryConfirm', { name: title }), { danger: true, okText: t('delete') }))) return;
    await deleteStory(story.id);
    await refreshStories();
    back();
  };

  return (
    <div class="page">
      <div class="page-inner">
        <div class="topbar">
          <button class="icon-btn" onClick={back} aria-label={t('back')}>
            <Icon name="back" />
          </button>
          <h1>{title}</h1>
        </div>
        <div class="two-col">
          <div class="sticky">
            <div class="story-head">
              <Cover title={title} src={story.cover} width={118} seal={story.lang === 'zh' ? '書' : '✦'} />
              <div class="grow">
                <h1>{title}</h1>
                {story.lang === 'zh' && story.viName && <div class="muted">{story.name}</div>}
                {story.author && (
                  <div class="small faint" style={{ marginTop: 4 }}>
                    {t('author')}: {story.author}
                  </div>
                )}
                <div class="row wrap" style={{ marginTop: 8, gap: 6 }}>
                  <span class="badge">{story.lang === 'zh' ? '中文' : 'Tiếng Việt'}</span>
                  {story.kind === 'web' && <span class="badge gold">sto9</span>}
                </div>
              </div>
            </div>
            {(story.viIntro || story.intro) && <Intro text={(story.lang === 'zh' && story.viIntro) || story.intro || ''} />}
            <button class="btn btn-primary btn-block" onClick={() => go({ name: 'reader', id: story.id, idx: story.lastChapter })}>
              <Icon name="book" size={19} /> {story.lastChapter > 0 ? t('continueReading') : t('startReading')}
            </button>
            <div class="stats">
              <div class="stat">
                <b>{chs.length}</b>
                <small>{t('chapters', { n: '' }).trim()}</small>
              </div>
              <div class="stat">
                <b>{edited}</b>
                <small>{t('statusEdited')}</small>
              </div>
              <div class="stat">
                <b>{chs.length ? Math.round(((story.lastChapter + 1) / chs.length) * 100) : 0}%</b>
                <small>{t('continueReading')}</small>
              </div>
            </div>
            <div class="actions">
              {story.kind === 'web' && (
                <button class="action" onClick={onCheckNew} disabled={!!busy}>
                  {busy === 'new' ? <div class="spinner" /> : <Icon name="refresh" size={20} />} {t('checkNew')}
                </button>
              )}
              {story.lang === 'zh' && (
                <button class="action" onClick={() => setSheet('ner')}>
                  <Icon name="userSearch" size={20} /> {t('analyzeNames')}
                </button>
              )}
              {story.lang === 'zh' && (
                <button class="action" onClick={() => setSheet('dict')}>
                  <Icon name="book" size={20} /> {t('storyDict')}
                </button>
              )}
              <button class="action" onClick={onEditAll}>
                <Icon name="sparkles" size={20} /> {t('editAll')}
              </button>
              <button class="action" onClick={() => (isPro() ? setSheet('export') : (toast(t('exportProOnly')), go({ name: 'premium' })))}>
                <Icon name={isPro() ? 'share' : 'lock'} size={20} /> {t('exportEpub')}
                {!isPro() && <span class="badge gold" style={{ marginLeft: 'auto' }}>Pro</span>}
              </button>
              <button class="action" onClick={onDelete} style={{ color: 'var(--danger)' }}>
                <Icon name="trash" size={20} /> {t('deleteStory')}
              </button>
            </div>
          </div>
          <div>
            <div class="section-title">
              <span>{t('chapterList')}</span>
              <span class="faint small">{chs.length}</span>
            </div>
            <div class="search" style={{ marginBottom: 12 }}>
              <Icon name="search" size={18} />
              <input class="input" placeholder={t('searchChapters')} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
            </div>
            <ChapterList story={story} chapters={filtered} onOpen={(idx) => go({ name: 'reader', id: story.id, idx })} />
          </div>
        </div>
      </div>
      {sheet === 'ner' && <NerSheet story={story} onClose={() => setSheet('')} />}
      {sheet === 'dict' && <DictSheet story={story} onClose={() => setSheet('')} />}
      {sheet === 'export' && <ExportSheet story={story} onClose={() => setSheet('')} />}
    </div>
  );
}

const PAGE = 120;
export function ChapterList({ story, chapters, onOpen, current }: { story: S; chapters: Chapter[]; onOpen: (idx: number) => void; current?: number }) {
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    if (current !== undefined) {
      const pos = chapters.findIndex((c) => c.idx === current);
      if (pos >= limit) setLimit(pos + PAGE);
    }
  }, [current, chapters.length]);
  return (
    <div class="list">
      {chapters.slice(0, limit).map((c) => (
        <button key={c.idx} class={`ch-row ${c.idx === (current ?? story.lastChapter) ? 'cur' : ''}`} onClick={() => onOpen(c.idx)} id={`ch-${c.idx}`}>
          <span class="num">{c.number || c.idx + 1}</span>
          <span class="tt">
            <b>{story.lang === 'zh' ? c.viTitle || c.title : c.title || `#${c.idx + 1}`}</b>
            {story.lang === 'zh' && c.viTitle && <small>{c.title}</small>}
          </span>
          <span class={`dot ${c.edited ? 'ok' : c.hasSource ? 'src' : ''}`} title={c.edited ? t('statusEdited') : c.hasSource ? t('statusSource') : t('statusOnline')} />
        </button>
      ))}
      {chapters.length > limit && (
        <button class="item" onClick={() => setLimit(limit + PAGE * 3)} style={{ justifyContent: 'center', color: 'var(--accent)', fontWeight: 650 }}>
          +{chapters.length - limit}
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- NER
export function NerSheet({ story, onClose, initialRange = '', autoRun = false, onSaved }: { story: S; onClose: () => void; initialRange?: string; autoRun?: boolean; onSaved?: () => void }) {
  const [range, setRange] = useState(initialRange);
  const [prog, setProg] = useState<[number, number] | null>(null);
  const [cands, setCands] = useState<NameCandidate[] | null>(null);
  const [cancel] = useState({ cancelled: false });
  const s = settings.value;
  useEffect(() => () => void (cancel.cancelled = true), []);
  useEffect(() => {
    if (autoRun && lacReady.value) void run();
  }, []);

  const run = async () => {
    setProg([0, 1]);
    try {
      const res = await analyzeStory(story, { range, onProgress: (d, tt) => setProg([d, tt]), cancel });
      setCands(res);
    } catch (e) {
      toast((e as Error).message === 'LAC_MISSING' ? t('nerNeedModel') : (e as Error).message);
    } finally {
      setProg(null);
    }
  };
  const save = async () => {
    if (!cands) return;
    const pick = cands.filter((c) => c.checked);
    await putNames(pick.map((c) => ({ storyId: story.id, han: c.han, vi: c.vi, pinyin: c.pinyin, type: c.type, count: c.count })));
    toast(t('nerSaved', { n: pick.length }));
    onSaved?.();
    onClose();
  };
  const upd = (i: number, p: Partial<NameCandidate>) => setCands(cands!.map((c, j) => (j === i ? { ...c, ...p } : c)));
  const typeLabel = (x: string) => (x === 'PER' ? t('nerPer') : x === 'LOC' ? t('nerLoc') : t('nerOrg'));

  return (
    <Sheet onClose={onClose} title={t('nerTitle')}>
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
      {!cands && (
        <div class="stack">
          <div class="field">
            <label>{t('nerRange')}</label>
            <input class="input" value={range} placeholder="1-50" onInput={(e) => setRange((e.target as HTMLInputElement).value)} />
            <span class="tiny faint">{t('nerRangeHint')}</span>
          </div>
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
          {prog ? (
            <div>
              <div class="row small" style={{ marginBottom: 8 }}>
                <div class="spinner" /> {t('nerRunning', { d: prog[0], t: prog[1] })}
              </div>
              <div class="progress">
                <i style={{ width: `${(prog[0] / Math.max(1, prog[1])) * 100}%` }} />
              </div>
            </div>
          ) : (
            <button class="btn btn-primary" onClick={run} disabled={!lacReady.value}>
              <Icon name="userSearch" size={19} /> {t('nerRun')}
            </button>
          )}
        </div>
      )}
      {cands && cands.length === 0 && <div class="empty">{t('nerEmpty')}</div>}
      {cands && cands.length > 0 && (
        <>
          <div class="small faint" style={{ marginBottom: 6 }}>
            {t('nerSettings', { a: s.nerMinLen, b: s.nerMaxLen, c: s.nerMinFreq })}
          </div>
          <div>
            {cands.slice(0, 400).map((c, i) => (
              <div class="name-row" key={c.han}>
                <button class={`check ${c.checked ? 'on' : ''}`} onClick={() => upd(i, { checked: !c.checked })}>
                  <Icon name="check" size={14} stroke={3} />
                </button>
                <div class="stack" style={{ gap: 6 }}>
                  <div class="row">
                    <span class="han">{c.han}</span>
                    <span class="badge">{typeLabel(c.type)}</span>
                    <span class="tiny faint">{t('nerTimes', { n: c.count })}</span>
                    {c.exists && <span class="badge ok">{t('nerExists')}</span>}
                  </div>
                  <div class="row">
                    <input class="input" value={c.vi} aria-label={t('hanviet')} onInput={(e) => upd(i, { vi: (e.target as HTMLInputElement).value })} />
                    <input class="input" value={c.pinyin} aria-label={t('pinyin')} onInput={(e) => upd(i, { pinyin: (e.target as HTMLInputElement).value })} />
                  </div>
                </div>
              </div>
            ))}
          </div>
          <button class="btn btn-primary btn-block" style={{ marginTop: 14 }} onClick={save}>
            {t('nerSave', { n: cands.filter((c) => c.checked).length })}
          </button>
        </>
      )}
    </Sheet>
  );
}

function DictSheet({ story, onClose }: { story: S; onClose: () => void }) {
  const [names, setNames] = useState<StoryName[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    void listNames(story.id).then((l) => setNames(l.sort((a, b) => b.count - a.count)));
  }, []);
  const upd = async (n: StoryName, p: Partial<StoryName>) => {
    const nn = { ...n, ...p };
    setNames(names!.map((x) => (x.han === n.han ? nn : x)));
    await putNames([nn]);
  };
  const del = async (n: StoryName) => {
    await deleteName(story.id, n.han);
    setNames(names!.filter((x) => x.han !== n.han));
  };
  const list = (names || []).filter((n) => !q || `${n.han} ${n.vi} ${n.pinyin}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Sheet onClose={onClose} title={t('storyDict')}>
      {names && names.length === 0 && <div class="empty">{t('dictEmpty')}</div>}
      {names && names.length > 0 && (
        <>
          <div class="search" style={{ marginBottom: 8 }}>
            <Icon name="search" size={18} />
            <input class="input" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
          </div>
          {list.slice(0, 500).map((n) => (
            <div class="name-row" key={n.han} style={{ gridTemplateColumns: '1fr auto' }}>
              <div class="stack" style={{ gap: 6 }}>
                <span class="han">{n.han}</span>
                <div class="row">
                  <input class="input" value={n.vi} onChange={(e) => upd(n, { vi: (e.target as HTMLInputElement).value })} />
                  <input class="input" value={n.pinyin} onChange={(e) => upd(n, { pinyin: (e.target as HTMLInputElement).value })} />
                </div>
              </div>
              <button class="icon-btn plain" onClick={() => del(n)} aria-label={t('delete')}>
                <Icon name="trash" size={18} />
              </button>
            </div>
          ))}
        </>
      )}
    </Sheet>
  );
}

function Intro({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 180 || text.split('\n').length > 3;
  return (
    <div class="card intro">
      <div class="small faint" style={{ marginBottom: 6, fontWeight: 600 }}>{t('storyIntro')}</div>
      <div class={`intro-text ${open || !long ? 'open' : ''}`}>
        {text.split('\n').map((l, i) => (
          <p key={i}>{l}</p>
        ))}
      </div>
      {long && (
        <button class="link-btn" onClick={() => setOpen(!open)}>
          {open ? t('showLess') : t('showMore')}
        </button>
      )}
    </div>
  );
}

function ExportSheet({ story, onClose }: { story: S; onClose: () => void }) {
  const [mode, setMode] = useState<'edit' | 'convert'>('edit');
  const [fill, setFill] = useState(true);
  const [prog, setProg] = useState<[number, number] | null>(null);
  const run = async () => {
    setProg([0, 1]);
    try {
      const chapters = await collectExport(story, mode, fill, (d, tt) => setProg([d, tt]));
      if (!chapters.length) throw new Error(t('exportEmpty'));
      const title = storyTitle(story);
      const bytes = buildEpub(
        {
          id: story.id,
          title,
          author: story.author,
          lang: 'vi',
          intro: (story.lang === 'zh' && story.viIntro) || story.intro || '',
          cover: story.cover.startsWith('data:') ? story.cover : '',
        },
        chapters,
      );
      const name = `${safeName(title)}${mode === 'convert' ? ' (convert)' : ''}.epub`;
      if (isNative) {
        const r = await Filesystem.writeFile({ path: name, data: bytesToBase64(bytes), directory: Directory.Cache });
        await Share.share({ title: name, url: r.uri, dialogTitle: t('exportEpub') });
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/epub+zip' }));
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      }
      toast(t('exported'));
      onClose();
    } catch (e) {
      if (!/cancel/i.test(String((e as Error).message))) toast((e as Error).message);
    } finally {
      setProg(null);
    }
  };
  return (
    <Sheet onClose={onClose} title={t('exportEpub')}>
      <div class="stack">
        <div class="field">
          <label>{t('exportMode')}</label>
          <Seg value={mode} onChange={setMode} options={[{ v: 'edit', label: t('exportEdited') }, { v: 'convert', label: t('exportConvert') }]} />
        </div>
        {mode === 'edit' && (
          <div class="row">
            <span class="grow small">{t('exportFill')}</span>
            <Switch on={fill} onChange={setFill} />
          </div>
        )}
        {prog ? (
          <div class="row small">
            <div class="spinner" /> {t('exporting', { d: prog[0], t: prog[1] })}
          </div>
        ) : (
          <button class="btn btn-primary" onClick={run}>
            <Icon name="share" size={18} /> {t('exportEpub')}
          </button>
        )}
      </div>
    </Sheet>
  );
}
