import { useSecureScreen } from '../core/guard';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { t, lang } from '../i18n';
import { Icon } from './icons';
import { Cover, back, go, toast, confirmBox, Sheet, Seg, Switch, PageHeader, askGeminiKey, TextInput, Select } from './kit';
import { dictStore } from '../core/qt/dict';
import { storyTitle } from './Library';
import { getStory, listChapters, deleteStory, listNames, putNames, deleteName, textHeads, type Chapter, type Story as S, type StoryName } from '../core/db';
import { checkNewChapters, collectExport, refreshStories, fillViTitles, ensureIntro, repairNumbers } from '../core/library';
import { buildEpub, bytesToBase64, compactCover } from '../core/epubWrite';
import { enqueue, doneTick, dropStory, afterDownload, pipeCanEdit, editPending, cancelEdit, queue, active } from '../core/queue';
import { formatHeading, userEditable } from '../core/text';
import { translating, trKind, readingLang, isPro, settings, canEdit, canChooseReadLang, patchSettings } from '../core/settings';
import { mtReady } from '../core/resources';
import { usePipeCounts, pipeRows, PipeMeters, trLabel } from './Pipeline';
import { READ_LANGS } from '../core/langs';
import { textCount, getText } from '../core/db';
import { SkippedSheet } from './SkippedNames';
import { langInfo } from '../core/langs';
import { tx } from '../core/metaTr';
import { NerSheet } from './NerSheet';
import { unlockExport, leftLabel } from './Unlock';
import { dlJobs, dlDone, isDownloaded, cancelDownload, downloadChapters, chapterPace, dlQuota } from '../core/download';
import { dlStateText, DlQuotaCard } from './Downloads';
import { saveFile } from '../core/files';
import { exportFileName, exportNames, getSkipped, type NameCandidate } from '../core/ner/analyze';
import { safeName } from '../core/text';
import { isNative } from '../core/platform';
import { bgHint } from './bgHint';
import { siteFor } from '../core/web/site';

export function StoryPage({ id }: { id: string }) {
  const [story, setStory] = useState<S | null>(null);
  const [chs, setChs] = useState<Chapter[]>([]);
  const [busy, setBusy] = useState('');
  const [sheet, setSheet] = useState<'' | 'ner' | 'dict' | 'export'>('');
  const tick = doneTick.value;

  const load = async () => {
    const s = await getStory(id);
    if (!s) return back();
    setStory(s);
    void ensureIntro(s).then((s2) => s2 !== s && setStory(s2));
    const list = await listChapters(id);
    await repairNumbers(s, list); // mục lục "1.齊彧" lưu từ bản cũ: nhận lại số chương
    setChs(list);
    // chương mất số (bản cũ): đọc lại mục lục trang nguồn một lần, không chặn trang truyện
    void repairNumbers(s, list, true).then(async (f) => f.length && setChs([...(await listChapters(id))]));
    if (s.lang === 'zh' && list.some((c) => !c.viTitle)) {
      await fillViTitles(s, list);
      setChs([...(await listChapters(id))]);
    }
  };
  useEffect(() => {
    void load();
  }, [id, tick]);

  // số chương đã tải / đã phân tích Names / đã biên tập (nút Tải xuống gộp 3 bước)
  const pc = usePipeCounts(id);
  if (!story) return <div class="page" />;
  const title = storyTitle(story);
  // chương đang đọc theo idx (không theo vị trí trong mảng)
  const lastCh = chs.find((c) => c.idx === story.lastChapter);
  const edited = chs.filter((c) => c.edited).length;
  const dj = dlJobs.value[story.id];
  const pipeBusy = (!!dj && dj.state !== 'done' && dj.state !== 'stopped') || editPending(story.id) > 0;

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
  // Tải xuống = tải -> phân tích Names -> biên tập. Chương chưa có: tải (theo lượt tải trong ngày của gói, truyện khác đang tải thì chờ),
  // tải xong từng chương tự phân tích Names rồi biên tập; chương đã tải: chỉ phân tích Names + biên tập
  const onDownload = async () => {
    const missing = chs.filter((c) => !isDownloaded(c));
    const have = chs.filter((c) => isDownloaded(c));
    const editable = pipeCanEdit(story);
    const todo = story.lang !== 'zh' ? [] : editable ? have.filter((c) => userEditable(c) && !c.edited) : have;
    if (!missing.length && !todo.length) return toast(t('pipeAllDone', { n: chs.length }));
    // xếp tải trước để biên tập biết truyện còn đang tải (biên tập chờ tải + Names xong hết)
    const r = missing.length ? downloadChapters(story, missing) : null;
    if (todo.length) void afterDownload(story.id, todo.map((c) => c.idx));
    if (r) {
      if (!r.added && !todo.length) return toast(t('dlAlready'));
      if (dlQuota().left <= 0) toast(t('dlAddedLimit', { n: r.added }), 4000);
      else if (r.added) toast(t(r.waiting ? 'dlAddedQueue' : 'dlAddedStart', { n: r.added, s: chapterPace(story) }), 3500);
    } else toast(t(editable ? 'pipeQueued' : 'pipeNerQueued', { n: todo.length }), 3500);
    if (story.lang === 'zh' && canEdit(story) && !editable) setTimeout(() => toast(translating() ? t('needGeminiKey') : t('mtMissing'), 4500), 3600);
    void bgHint();
  };
  const onEditAll = async () => {
    if (translating() && !settings.value.geminiKeys.some((k) => k.trim())) return void askGeminiKey(t('needGeminiKey'), t('enterGeminiKey'));
    if (!mtReady.value) return toast(t('mtMissing'), 4000);
    const todo = chs.filter((c) => !c.edited && userEditable(c));
    if (!todo.length) return;
    if (!(await confirmBox(t('editAllConfirm', { n: todo.length })))) return;
    const kind = translating() ? trKind() : 'edit';
    enqueue(todo.map((c) => ({ storyId: story.id, idx: c.idx, kind, user: true })));
    void bgHint();
    toast(t('editAllQueued', { n: todo.length }), 3500);
  };
  const onDelete = async () => {
    if (!(await confirmBox(t('deleteStoryConfirm', { name: title }), { danger: true, okText: t('delete') }))) return;
    dropStory(story.id);
    cancelEdit(story.id);
    cancelDownload(story.id);
    await deleteStory(story.id);
    await refreshStories();
    back();
  };

  return (
    <div class="page story-page">
      <div class="story-bg" aria-hidden="true">
        {story.cover ? <img src={story.cover} alt="" referrerpolicy="no-referrer" /> : <span class="story-bg-grad" />}
      </div>
      <div class="page-inner">
        <PageHeader title={title} />
        <div class="two-col">
          <div class="sticky">
            <div class="story-head">
              <Cover title={title} src={story.cover} width={118} seal={story.lang === 'zh' ? '書' : '✦'} />
              <div class="grow">
                <h1>{title}</h1>
                {(story.lang === 'zh' || title !== story.name) && <div class="muted">{t('originalName')}: {story.name}</div>}
                {story.author && (
                  <div class="small faint" style={{ marginTop: '4px' }}>
                    {t('author')}: {tx(story.author, story.viAuthor || story.author)}
                  </div>
                )}
                <div class="row wrap" style={{ marginTop: '8px', gap: '6px' }}>
                  <span class="badge">{story.lang === 'zh' ? '中文' : 'Tiếng Việt'}</span>
                  {story.kind === 'web' && <span class="badge gold">{siteFor(story.url)?.label || 'web'}</span>}
                </div>
              </div>
            </div>
            {(story.viIntro || story.intro) && <Intro text={tx(story.intro, (story.lang === 'zh' && story.viIntro) || story.intro || '')} />}
            <button class="btn btn-primary btn-block" onClick={() => go({ name: 'reader', id: story.id, idx: story.lastChapter })}>
              <Icon name="book" size={19} />{' '}
              {story.lastChapter > 0
                ? lastCh?.number
                  ? t('continueAt', { n: lastCh.number })
                  : t('continueReading')
                : t('startReading')}
            </button>
            {story.lastChapter > 0 && lastCh && (
              <div class="small faint center" style={{ marginTop: '6px' }}>
                {tx(lastCh.title, lastCh.viTitle || lastCh.title)}
              </div>
            )}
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
              {(story.kind === 'web' || canEdit(story)) && (
                <button
                  class={`action pipe${pipeBusy ? ' busy' : ''}`}
                  onClick={story.kind === 'web' ? onDownload : onEditAll}
                  data-dl-count={`${pc?.dl ?? 0}/${chs.length}`}
                  data-ed-count={`${pc?.ed ?? edited}/${pc?.edTotal ?? chs.length}`}
                >
                  <span class="pipe-head">
                    <span class="act-ic">
                      <Icon name={story.kind === 'web' ? 'download' : 'sparkles'} size={20} />
                    </span>
                    <span class="act-body">
                      <span class="act-label">{story.kind === 'web' ? t('dlStory') : t('editAll')}</span>
                      {story.lang === 'zh' && <small class="pipe-sub">{t(story.kind === 'web' ? 'pipeSub' : 'pipeSubLocal')}</small>}
                    </span>
                    {pipeBusy && <span class="pipe-live" aria-hidden="true" />}
                  </span>
                  {pc && <PipeMeters rows={pipeRows(story, pc, false)} busy={pipeBusy} />}
                </button>
              )}
              {canChooseReadLang() && canEdit(story) && <TranslateAllCard story={story} chs={chs} />}
              {story.kind === 'web' && (
                <button class="action" onClick={onCheckNew} disabled={!!busy}>
                  {busy === 'new' ? <div class="spinner" /> : <Icon name="refresh" size={20} />} {t('checkNew')}
                </button>
              )}
              {story.lang === 'zh' && (
                <button class="action" onClick={() => setSheet('dict')}>
                  <Icon name="book" size={20} /> {t('storyDict')}
                </button>
              )}
              <button class="action" onClick={() => setSheet('export')}>
                <Icon name={isPro() ? 'share' : 'lock'} size={20} /> {t('exportEpub')}
                <span class="badge gold" style={{ marginLeft: 'auto' }}>{leftLabel('epub')}</span>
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
            <ChapterList story={story} chapters={chs} onOpen={(idx) => go({ name: 'reader', id: story.id, idx })} />
          </div>
        </div>
      </div>
      {sheet === 'ner' && <NerSheet story={story} onClose={() => setSheet('')} />}
      {sheet === 'dict' && <DictSheet story={story} onClose={() => setSheet('')} />}
      {sheet === 'export' && <ExportSheet story={story} onClose={() => setSheet('')} />}
    </div>
  );
}

/** Mục lục đầy đủ (không phân trang) có tìm kiếm; cuộn tới chương đang đọc. */
/** Thứ tự mục lục (dùng chung trang truyện và trình đọc, nhớ trên máy): tăng dần / giảm dần */
const tocDesc = signal(localStorage.getItem('gb.tocDesc') === '1');
const toggleTocOrder = () => {
  tocDesc.value = !tocDesc.value;
  try {
    localStorage.setItem('gb.tocDesc', tocDesc.value ? '1' : '0');
  } catch {
    /* bỏ qua */
  }
};

export function ChapterList({ story, chapters, onOpen, current }: { story: S; chapters: Chapter[]; onOpen: (idx: number) => void; current?: number }) {
  const [q, setQ] = useState('');
  const cur = current ?? story.lastChapter;
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    const all = chapters.map((c, i) => ({ c, i }));
    const hit = k ? all.filter(({ c }) => `${c.number} ${c.title} ${c.viTitle}`.toLowerCase().includes(k)) : all;
    return tocDesc.value ? hit.reverse() : hit;
  }, [chapters, q, tocDesc.value]);
  useEffect(() => {
    if (current === undefined) return;
    requestAnimationFrame(() => document.getElementById(`ch-${current}`)?.scrollIntoView({ block: 'center' }));
  }, [current, chapters.length]);
  // nút lên đầu / xuống cuối: chỉ hiện khi đang lướt danh sách (ẩn sau 3,5 giây không cuộn)
  const box = useRef<HTMLDivElement>(null);
  const [scrolling, setScrolling] = useState(false);
  useEffect(() => {
    let timer = 0;
    const on = () => {
      const r = box.current?.getBoundingClientRect();
      if (!r || r.top > innerHeight * 0.4 || r.bottom < innerHeight * 0.6) return setScrolling(false);
      setScrolling(true);
      clearTimeout(timer);
      timer = window.setTimeout(() => setScrolling(false), 3500);
    };
    document.addEventListener('scroll', on, true);
    return () => (document.removeEventListener('scroll', on, true), clearTimeout(timer));
  }, []);
  const zh = story.lang === 'zh';
  const web = story.kind === 'web';
  const job = dlJobs.value[story.id];
  // đọc bằng ngôn ngữ khác: đánh dấu chương đã dịch và hiện tiêu đề đã dịch
  const trLang = translating() ? readingLang() : '';
  const [trHeads, setTrHeads] = useState<Map<number, string>>(new Map());
  const tick = doneTick.value;
  useEffect(() => {
    if (!trLang) return setTrHeads(new Map());
    let alive = true;
    void textHeads(story.id, `tr:${trLang}`).then((m) => alive && setTrHeads(m));
    return () => {
      alive = false;
    };
  }, [story.id, trLang, tick]);
  void dlDone.value; // cập nhật khi có chương tải xong
  return (
    <div class="chl" ref={box}>
      {web && job && job.state !== 'done' && (
        <div class="dl-card col">
          <div class="row" style={{ gap: '12px', width: '100%' }}>
            <div class="dl-ic">
              <Icon name="download" size={20} />
            </div>
            <div class="grow" style={{ minWidth: '0px' }}>
              <b>{dlStateText(job)}</b>
              <div class="progress" style={{ marginTop: '6px' }}>
                <i style={{ width: `${Math.round((job.done / Math.max(1, job.total)) * 100)}%` }} />
              </div>
            </div>
            <button class="btn btn-sm btn-ghost" onClick={() => cancelDownload(story.id)}>
              {t('dlCancel')}
            </button>
          </div>
          {job.state === 'limit' && <DlQuotaCard />}
        </div>
      )}
      <div class="search chl-search">
        <Icon name="search" size={18} />
        <TextInput class="input" placeholder={t('searchChapters')} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        {q && <span class="chl-count">{shown.length}</span>}
      </div>
      <div class="chl-legend">
        {trLang && (
          <span>
            <i class="dot tr" /> {t('statusTranslated', { lang: langInfo(trLang).native })}
          </span>
        )}
        <span>
          <i class="dot ok" /> {t('statusEdited')}
        </span>
        <span>
          <i class="dot src" /> {t('statusSource')}
        </span>
        <span>
          <i class="dot" /> {t('statusOnline')}
        </span>
        <button class="chl-sort" onClick={toggleTocOrder} aria-label={t('tocOrder')}>
          <Icon name={tocDesc.value ? 'sortDesc' : 'sortAsc'} size={16} />
          {tocDesc.value ? t('tocDesc') : t('tocAsc')}
        </button>
      </div>
      {shown.length === 0 ? (
        <div class="empty small">{t('noChapterFound')}</div>
      ) : (
        <div class="chl-list">
          {shown.map(({ c, i }) => {
            // mục không phải chương (lời tựa…) mang cùng số với chương sau -> không hiện số
            const num = c.number && chapters[i + 1]?.number !== c.number ? c.number : '';
            // chương không có tên (nguồn chỉ ghi số chương): hiện "Chương N"
            const trHead = trHeads.get(c.idx);
            // tiêu đề đã dịch: bỏ phần "Chapter 12:" (số đã có ở cột bên trái)
            const trTitle = trHead ? trHead.replace(/^[^:：]{1,24}[:：]\s*/, '').trim() || trHead : '';
            const viT = zh ? c.viTitle || c.title : c.title;
            const title = trTitle || (viT ? tx(c.title, viT) : '') || (c.number ? formatHeading(c.number, '') : `#${c.idx + 1}`);
            return (
              <div role="button" tabIndex={0} key={c.idx} class={`chx ${c.idx === cur ? 'cur' : ''}`} onClick={() => onOpen(c.idx)} id={`ch-${c.idx}`}>
                <span class="chx-n">{num || <Icon name="book" size={14} />}</span>
                <span class="chx-t">
                  <b>{title}</b>
                  {title !== viT && viT ? <small>{viT}</small> : zh && c.viTitle && <small>{c.title}</small>}
                </span>
                {c.idx === cur && <span class="chx-now">{t('reading')}</span>}
                <span
                  class={`dot ${trHead ? 'tr' : c.edited ? 'ok' : isDownloaded(c) ? 'src' : ''}`}
                  title={trHead ? t('statusTranslated', { lang: langInfo(trLang).native }) : c.edited ? t('statusEdited') : isDownloaded(c) ? t('statusSource') : t('statusOnline')}
                />
              </div>
            );
          })}
        </div>
      )}
      {shown.length > 30 && (
        <div class={`chl-jump ${scrolling ? 'on' : ''}`}>
          <div class="chl-jump-in">
          <button class="icon-btn" aria-label={t('tocTop')} title={t('tocTop')} onClick={() => jumpTo(shown[0].c.idx, 'start')}>
            <Icon name="chevronUp" size={20} />
          </button>
          <button class="icon-btn" aria-label={t('tocBottom')} title={t('tocBottom')} onClick={() => jumpTo(shown[shown.length - 1].c.idx, 'end')}>
            <Icon name="chevronDown" size={20} />
          </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Mục lục dài: nhảy lên chương đầu / xuống chương cuối (cuộn đúng khung đang cuộn: trang truyện hoặc bảng mục lục). */
function jumpTo(idx: number, block: 'start' | 'end') {
  // các dòng dùng content-visibility (chiều cao ước lượng): cuộn lại vài khung hình cho tới khi vị trí đứng yên
  let n = 0;
  const go = () => {
    document.getElementById(`ch-${idx}`)?.scrollIntoView({ block, behavior: 'instant' as ScrollBehavior });
    if (++n < 6) requestAnimationFrame(go);
  };
  go();
}

// ---------------------------------------------------------------- NER
function DictSheet({ story, onClose }: { story: S; onClose: () => void }) {
  useSecureScreen(); // không cho chụp / quay màn hình từ điển tên riêng của truyện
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
  // tên bỏ qua khi phân tích Names (dính chữ / trùng từ thường): người dùng tự xem và thêm
  const [skipN, setSkipN] = useState(0);
  const [skipOpen, setSkipOpen] = useState(false);
  const reload = () => {
    void listNames(story.id).then((l) => setNames(l.sort((a, b) => b.count - a.count)));
    void getSkipped(story.id).then((l) => setSkipN(l.length));
  };
  useEffect(() => void getSkipped(story.id).then((l) => setSkipN(l.length)), [story.id]);
  const doExport = async () => {
    if (!names?.length || !(await unlockExport(t('dictExport'), 'dict'))) return;
    const text = exportNames(names.map((n) => ({ han: n.han, vi: n.vi, pinyin: n.pinyin }) as NameCandidate));
    try {
      await saveFile(exportFileName(story), text, 'text/plain;charset=utf-8', t('dictExport'));
      toast(t('nerExported', { n: text ? text.split('\n').length : 0 }));
    } catch (e) {
      if (!/cancel/i.test(String((e as Error).message))) toast((e as Error).message);
    }
  };
  return (
    <Sheet onClose={onClose} title={t('storyDict')} wide tall>
      <div class="dict-top">
        <div class="dict-cover">
          <Cover title={storyTitle(story)} src={story.cover} width={48} seal={story.lang === 'zh' ? '書' : '✦'} />
        </div>
        <div class="grow" style={{ minWidth: '0px' }}>
          <b class="ellipsis">{storyTitle(story)}</b>
          <small>{t('dictCount', { n: (names?.length || 0).toLocaleString(lang.value) })}</small>
        </div>
      </div>
      {skipN > 0 && (
        <button class="dict-skip" onClick={() => setSkipOpen(true)} data-skip-open>
          <span class="act-ic">
            <Icon name="userSearch" size={18} />
          </span>
          <span class="grow">
            <b>{t('nerSkipTitle', { n: skipN.toLocaleString(lang.value) })}</b>
            <small>{t('nerSkipHint')}</small>
          </span>
          <Icon name="chevronRight" size={18} />
        </button>
      )}
      {skipOpen && <SkippedSheet storyId={story.id} onClose={() => setSkipOpen(false)} onAdded={reload} />}
      {names && names.length === 0 && <div class="empty">{t('dictEmpty')}</div>}
      {names && names.length > 0 && (
        <>
          <div class="dict-tools">
            <div class="search grow">
              <Icon name="search" size={18} />
              <TextInput class="input" value={q} placeholder={t('dictSearch', { n: names.length.toLocaleString(lang.value) })} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
            </div>
            <button class="dict-export" onClick={doExport} aria-label={t('dictExport')} title={t('dictExport')}>
              <Icon name={isPro() ? 'download' : 'lock'} size={16} />
              TXT
              <span class="badge gold">{leftLabel('dict')}</span>
            </button>
          </div>
          <div class="dict-list">
            {list.slice(0, 500).map((n) => (
              <div class="dict-row" key={n.han}>
                <span class="dict-han">{n.han}</span>
                <label class="dict-in">
                  <span>{t('hanviet')}</span>
                  <TextInput value={n.vi} onChange={(e) => upd(n, { vi: (e.target as HTMLInputElement).value })} />
                </label>
                <label class="dict-in">
                  <span>Pinyin</span>
                  <input value={n.pinyin} onChange={(e) => upd(n, { pinyin: (e.target as HTMLInputElement).value })} />
                </label>
                <button class="dict-del" onClick={() => del(n)} aria-label={t('delete')}>
                  <Icon name="trash" size={16} />
                </button>
              </div>
            ))}
          </div>
          {list.length > 500 && <p class="tiny faint center">{t('dictMore', { n: list.length - 500 })}</p>}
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
      <div class="small faint" style={{ marginBottom: '6px', fontWeight: 600 }}>{t('storyIntro')}</div>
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
  const [have, setHave] = useState<[number, number] | null>(null);
  useEffect(() => {
    void listChapters(story.id).then((l) => setHave([l.filter((c) => c.hasSource || c.edited).length, l.length]));
  }, []);
  const run = async () => {
    if (have && !have[0]) return toast(t('exportNone'));
    // bản convert cần từ điển QT (tự tải từ Drive khi mở app lần đầu; chỉ báo nếu đang tải dở)
    if (story.lang === 'zh' && (mode === 'convert' || fill) && !(await dictStore.ready())) return toast(t('dictLoading'));
    if (!(await unlockExport(t('exportEpub'), 'epub'))) return;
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
          cover: story.cover.startsWith('data:') ? await compactCover(story.cover) : '',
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
        {have && (
          <div class={`export-note ${have[0] ? '' : 'warn'}`}>
            <Icon name="download" size={16} /> {have[0] ? t('dlOnlyDownloaded', { n: have[0].toLocaleString(lang.value), total: have[1].toLocaleString(lang.value) }) : t('exportNone')}
          </div>
        )}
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

/** Ngôn ngữ của "Dịch cả truyện" (nhớ trên máy): mặc định ngôn ngữ đọc, đọc tiếng Việt thì ngôn ngữ giao diện / English. */
const trAllLang = signal(localStorage.getItem('gb.trAllLang') || '');
const defaultTrLang = () => {
  const r = readingLang();
  if (r !== 'vi') return r;
  const ui = settings.value.uiLang;
  return ui && ui !== 'vi' && READ_LANGS.some((l) => l.code === ui) ? ui : 'en';
};

/**
 * Dịch cả truyện (giao diện không phải tiếng Việt, truyện Trung): chọn ngôn ngữ, Gemini dịch bản biên tập tiếng Việt của các chương
 * đã có (truyện online: chương đã tải; chương chưa biên tập thì biên tập trước). Cần API key Gemini.
 */
function TranslateAllCard({ story, chs }: { story: S; chs: Chapter[] }) {
  const lang = READ_LANGS.some((l) => l.code === trAllLang.value && l.code !== 'vi') ? trAllLang.value : defaultTrLang();
  const kind = `tr:${lang}` as const;
  const tick = doneTick.value;
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    void textCount(story.id, kind).then((x) => live && setN(x));
    return () => void (live = false);
  }, [story.id, kind, tick]);
  const have = chs.filter((c) => story.kind !== 'web' || isDownloaded(c));
  const busy = queue.value.some((j) => j.storyId === story.id && j.kind === kind) || active.value.some((j) => j.storyId === story.id && j.kind === kind);
  const pick = (v: string) => {
    trAllLang.value = v;
    localStorage.setItem('gb.trAllLang', v);
  };
  const run = async () => {
    if (!settings.value.geminiKeys.some((k) => k.trim())) return void askGeminiKey(t('needGeminiKey'), t('enterGeminiKey'));
    if (!mtReady.value) return toast(t('mtMissing'), 4000);
    if (!have.length) return toast(t('trAllNone'), 4000);
    const done = new Set<number>();
    for (const c of have) if (await getText(story.id, c.idx, kind)) done.add(c.idx);
    const todo = have.filter((c) => userEditable(c) && !done.has(c.idx));
    if (!todo.length) return toast(t('trAllDone', { l: langInfo(lang).native }));
    if (!(await confirmBox(t('trAllConfirm', { n: todo.length, l: langInfo(lang).native })))) return;
    enqueue(todo.map((c) => ({ storyId: story.id, idx: c.idx, kind, user: true })));
    void bgHint();
    toast(t('trAllQueued', { n: todo.length, l: langInfo(lang).native }), 3500);
    // đọc bằng ngôn ngữ khác: hỏi đổi ngôn ngữ đọc để xem bản dịch
    if (readingLang() !== lang && (await confirmBox(t('trAllSwitch', { l: langInfo(lang).native }), { okText: t('trAllSwitchOk') }))) patchSettings({ readLang: lang });
  };
  return (
    <div class={`action pipe tr-all${busy ? ' busy' : ''}`} data-tr-all={`${lang} ${n}/${have.length}`}>
      <span class="pipe-head">
        <span class="act-ic">
          <Icon name="globe" size={20} />
        </span>
        <span class="act-body">
          <span class="act-label">{t('trAll')}</span>
          <small class="pipe-sub">{t('trAllSub')}</small>
        </span>
        {busy && <span class="pipe-live" aria-hidden="true" />}
      </span>
      <div class="tr-all-row">
        <div class="grow">
          <Select
            value={lang}
            title={t('trAllLang')}
            options={READ_LANGS.filter((l) => l.code !== 'vi').map((l) => ({ v: l.code, label: l.native, sub: l.name !== l.native ? l.name : undefined }))}
            onChange={pick}
          />
        </div>
        <button class="btn btn-primary btn-sm" onClick={run} data-tr-all-run>
          <Icon name="globe" size={16} /> {t('trAllRun')}
        </button>
      </div>
      <PipeMeters rows={[{ key: 'tr', a: Math.min(n, have.length), b: have.length, label: trLabel(lang) }]} busy={busy} />
    </div>
  );
}
