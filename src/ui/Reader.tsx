import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t, lang } from '../i18n';
import { Icon } from './icons';
import { back, go, Sheet, toast, Seg, Switch, ProgressRing, Cover } from './kit';
import { ChapterList } from './Story';
import { NerSheet } from './NerSheet';
import { storyTitle } from './Library';
import { getStory, listChapters, getText, putNames, putText, deleteText, type Chapter, type Story } from '../core/db';
import { convertChapter, ensureSource, sourceHeading, touchStory } from '../core/library';
import { saveEdited } from '../core/editor';
import { autoQueue, enqueue, current, doneJob, queue, lastError } from '../core/queue';
import { settings, patchSettings, readingLang } from '../core/settings';
import { dictReady, lacReady } from '../core/resources';
import { autoNames } from '../core/ner/analyze';
import { dictStore, firstMeaning } from '../core/qt/dict';
import type { LineResult, Kind } from '../core/qt/engine';
import { pinyinName } from '../core/ner/names';
import { appendLocal } from '../core/config';
import { junkPatternFor } from '../core/postprocess';
import { remote } from '../core/remote';
import * as tts from '../core/tts';
import { SUPPORT_EMAIL } from '../core/env';
import type { Key } from '../i18n';

type Tab = 'raw' | 'convert' | 'edit' | 'tr';

interface Content {
  raw?: string[];
  convert?: LineResult[];
  edit?: string[] | null;
  tr?: string[] | null;
}

let pendingAutoPlay = false;

export function Reader({ id, idx }: { id: string; idx: number }) {
  const [story, setStory] = useState<Story | null>(null);
  const [chs, setChs] = useState<Chapter[]>([]);
  const [tab, setTab] = useState<Tab>(readingLang() === 'en' ? 'tr' : 'edit');
  const [content, setContent] = useState<Content>({});
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const [sheet, setSheet] = useState<'' | 'toc' | 'config' | 'word' | 'para' | 'edit' | 'ner'>('');
  const [cfgPane, setCfgPane] = useState<CfgPane>('display');
  const [chrome, setChrome] = useState(false);
  const [tabMenu, setTabMenu] = useState(false);
  const [player, setPlayer] = useState(false);
  const [scrollPct, setScrollPct] = useState(0);
  const [slide, setSlide] = useState<number | null>(null);
  const [follow, setFollow] = useState(true);
  const [ttsOff, setTtsOff] = useState(false);
  const [junkMode, setJunkMode] = useState(false);
  const [sel, setSel] = useState<{ line: number; text: string; src: string; x: number; y: number } | null>(null);
  const [word, setWord] = useState<{ line: number; tok: number } | null>(null);
  const [para, setPara] = useState<{ line: number; text: string; src: string } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const s = settings.value;
  const ch = chs.find((c) => c.idx === idx);
  const ttsKey = `${id}|${idx}|${tab}`;
  const seg = tts.ttsSeg.value;
  const job = current.value;
  const jobHere = job && job.storyId === id && job.idx === idx ? job : null;
  const queuedHere = queue.value.some((j) => j.storyId === id && j.idx === idx);

  // ---------------------------------------------------------------- tải dữ liệu
  useEffect(() => {
    let alive = true;
    (async () => {
      const st = await getStory(id);
      if (!st || !alive) return;
      setStory(st);
      setChs(await listChapters(id));
    })();
    return () => {
      alive = false;
    };
  }, [id]);

  const loadChapter = useCallback(async () => {
    if (!story || !ch) return;
    setLoading(true);
    setErr('');
    const c: Content = {};
    try {
      c.edit = await getText(story.id, ch.idx, 'edit');
      c.tr = await getText(story.id, ch.idx, 'tr:en');
      const want: Tab = readingLang() === 'en' ? 'tr' : c.edit ? 'edit' : 'convert';
      setTab((cur) => (cur === 'raw' || cur === 'convert' ? cur : want === 'tr' ? 'tr' : c.edit ? 'edit' : cur === 'edit' ? 'convert' : want));
      const src = await ensureSource(story, ch);
      c.raw = [sourceHeading(story, ch), ...src];
      if (story.lang === 'vi' || dictReady.value) c.convert = await convertChapter(story, ch);
    } catch (e) {
      setErr((e as Error).message);
    }
    setContent(c);
    setLoading(false);
  }, [story, ch?.idx]);

  useEffect(() => {
    if (!story || !ch) return;
    void loadChapter();
    void touchStory(story, { lastChapter: ch.idx });
    void autoQueue(story, ch.idx);
    bodyRef.current?.scrollTo({ top: 0 });
    setScrollPct(0);
    setSel(null);
    // phân tích tên chương đang đọc + 3 chương sau (chạy nền), có tên mới -> convert lại chương hiện tại
    if (story.lang === 'zh' && lacReady.value) {
      const here = ch;
      void (async () => {
        const pos = chs.findIndex((c) => c.idx === here.idx);
        const next = chs.slice(pos, pos + 4);
        for (const c of next) await ensureSource(story, c).catch(() => {});
        const n = await autoNames(story, next.map((c) => c.idx));
        if (n && dictReady.value) {
          const conv = await convertChapter(story, here);
          setContent((c) => ({ ...c, convert: conv, raw: c.raw }));
        }
      })();
    }
  }, [story?.id, ch?.idx]);

  // TTS tự sang chương (kể cả khi ở nền) -> giao diện mở theo
  useEffect(() => {
    const c = tts.ttsChapter.value;
    if (!c) return;
    const [sid, sidx, stab] = c.key.split('|');
    if (sid === id && Number(sidx) !== idx) {
      if (stab) setTab(stab as Tab);
      go({ name: 'reader', id, idx: Number(sidx) }, true);
    }
  }, [tts.ttsChapter.value]);

  // bôi đen để xoá rác
  useEffect(() => {
    if (!junkMode) return;
    const onSel = () => {
      const s = window.getSelection();
      const txt = s?.toString().trim() || '';
      if (!s || !txt || !s.rangeCount) return setSel(null);
      const range = s.getRangeAt(0);
      const el = (range.startContainer.nodeType === 1 ? (range.startContainer as Element) : range.startContainer.parentElement)?.closest('[data-line]') as HTMLElement | null;
      if (!el || !bodyRef.current?.contains(el)) return setSel(null);
      const li = Number(el.dataset.line);
      const pre = document.createRange();
      pre.selectNodeContents(el);
      pre.setEnd(range.startContainer, range.startOffset);
      const start = pre.toString().length;
      const end = start + s.toString().length;
      let src = txt;
      const conv = tab === 'convert' ? content.convert?.[li] : undefined;
      if (conv && conv.tokens.length) {
        const toks = conv.tokens.filter((tk) => tk.oe > start && tk.os < end);
        if (toks.length) src = conv.src.slice(toks[0].ss, toks[toks.length - 1].se).trim();
      }
      const rect = range.getBoundingClientRect();
      setSel({ line: li, text: txt, src, x: rect.left + rect.width / 2, y: rect.top });
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, [junkMode, tab, content]);

  // chương hiện tại vừa biên tập/dịch xong -> tải lại
  useEffect(() => {
    const d = doneJob.value;
    if (d && d.storyId === id && d.idx === idx) {
      void (async () => {
        const edit = await getText(id, idx, 'edit');
        const tr = await getText(id, idx, 'tr:en');
        setContent((c) => ({ ...c, edit, tr }));
        if (d.kind === 'edit' && tab === 'convert' && readingLang() !== 'en') setTab('edit');
        const list = await listChapters(id);
        setChs(list);
      })();
    }
  }, [doneJob.value]);

  // theo câu đang đọc (trừ khi người dùng tự cuộn đi chỗ khác)
  useEffect(() => {
    if (!seg || !follow || !seg.key.startsWith(`${id}|${idx}|`)) return;
    const el = bodyRef.current?.querySelector(`[data-line="${seg.line}"]`) as HTMLElement | null;
    const b = bodyRef.current;
    if (!el || !b) return;
    const r = el.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    if (r.top < br.top + 40 || r.bottom > br.bottom - 80) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [seg?.line, seg?.key, follow]);
  useEffect(() => {
    if (tts.ttsState.value === 'stopped') (setFollow(true), setTtsOff(false), setPlayer(false));
  }, [tts.ttsState.value]);

  // dừng TTS khi rời màn hình đọc
  useEffect(() => () => tts.stop(), []);

  const lines: string[] = (() => {
    if (tab === 'raw') return content.raw || [];
    if (tab === 'convert') return (content.convert || []).map((r) => r.text);
    if (tab === 'edit') return content.edit || [];
    return content.tr || [];
  })();

  // tự đọc tiếp sau khi chuyển chương bằng TTS
  useEffect(() => {
    if (pendingAutoPlay && !loading && lines.length) {
      pendingAutoPlay = false;
      startTts(0);
    }
  }, [loading, lines.length, tab]);

  const goChapter = (d: number) => {
    const pos = chs.findIndex((c) => c.idx === idx);
    const next = chs[pos + d];
    if (!next) return;
    if (tts.ttsState.value === 'playing') {
      tts.stop();
      pendingAutoPlay = true;
    }
    go({ name: 'reader', id, idx: next.idx }, true);
  };

  /** Nội dung một chương để đọc tiếp bằng TTS (không cần giao diện). */
  const chapterFor = async (d: number, from: number): Promise<tts.TtsChapter | null> => {
    const pos = chs.findIndex((c) => c.idx === from);
    const c = chs[pos + d];
    if (!c || !story) return null;
    const ls = await chapterLines(story, c, tab);
    if (!ls.length) return null;
    return { key: `${id}|${c.idx}|${tab}`, lines: ls, title: (story.lang === 'zh' ? c.viTitle || c.title : c.title) || storyTitle(story) };
  };

  const startTts = (fromLine: number) => {
    const ttsLang = tab === 'tr' ? 'en' : tab === 'raw' && story?.lang === 'zh' ? 'vi' : 'vi';
    const keyIdx = () => Number((tts.ttsSeg.value?.key || ttsKey).split('|')[1]);
    tts.speak(ttsKey, lines, fromLine, ttsLang, {
      title: chTitle || storyTitle(story!),
      next: () => chapterFor(1, keyIdx()),
      prev: () => chapterFor(-1, keyIdx()),
    });
  };

  const tabs: { v: Tab; label: string }[] = [];
  if (story?.lang === 'zh') tabs.push({ v: 'raw', label: t('tabRaw') });
  tabs.push({ v: 'convert', label: t('tabConvert') });
  tabs.push({ v: 'edit', label: t('tabEdit') });
  if (readingLang() === 'en') tabs.push({ v: 'tr', label: t('tabTranslate') });

  if (!story) return <div class="reader" />;
  const title = storyTitle(story);
  const chTitle = ch ? (story.lang === 'zh' ? ch.viTitle || ch.title : ch.title) : '';

  /** Xoá đoạn bôi đen: thêm vào regex_rules (trên máy + Drive), áp dụng ngay cho chương đang đọc. */
  const removeJunk = async (x: { line: number; text: string; src: string }) => {
    const useSrc = tab === 'raw' || tab === 'convert';
    const p = junkPatternFor(useSrc ? x.src : x.text);
    await appendLocal('regex_rules.json', [p]);
    if (remote.available()) remote.configAppend('regex_rules.json', [p]).catch(() => {});
    window.getSelection()?.removeAllRanges();
    setSel(null);
    if (tab === 'edit' && content.edit && ch) {
      const cleaned = content.edit.map((l, i) => (i === x.line ? l.split(x.text).join('').replace(/\s{2,}/g, ' ').trim() : l)).filter((l, i) => i === 0 || l);
      const fixed = await saveEdited(story, ch, cleaned, true);
      setContent((c) => ({ ...c, edit: fixed }));
    } else if (tab === 'tr' && content.tr && ch) {
      const cleaned = content.tr.map((l, i) => (i === x.line ? l.split(x.text).join('').trim() : l)).filter((l, i) => i === 0 || l);
      await putText(story.id, ch.idx, 'tr:en', cleaned);
      setContent((c) => ({ ...c, tr: cleaned }));
    } else {
      await loadChapter();
    }
    toast(t('junkAdded'));
  };

  const requestJob = (kind: 'edit' | 'tr:en') => {
    if (!settings.value.geminiKeys.length) {
      toast(t('geminiNoKey'));
      return;
    }
    lastError.value = '';
    enqueue([{ storyId: id, idx, kind }], true);
  };

  // ---------------------------------------------------------------- hiển thị
  const renderBody = () => {
    if (loading) return [0, 1, 2, 3, 4, 5].map((i) => <div class="skeleton" key={i} style={{ width: `${90 - (i % 3) * 12}%` }} />);
    if (err) return <div class="empty">{t('loadFailed', { e: err })}</div>;
    if (tab === 'convert' && story.lang === 'zh' && !content.convert) return <div class="empty">{t('needDict')}</div>;
    if ((tab === 'edit' && !content.edit) || (tab === 'tr' && !content.tr)) {
      const isTr = tab === 'tr';
      const busy = !!jobHere || queuedHere;
      return (
        <div class="empty">
          <div class="art">{busy ? <ProgressRing p={jobHere?.progress || 0.02} size={48} /> : <Icon name="sparkles" size={38} />}</div>
          <h3>{busy ? (isTr ? t('translating') : t('editing')) : isTr ? t('notTranslated') : t('notEdited')}</h3>
          {!busy && <p>{t('notEditedSub')}</p>}
          {busy && jobHere && <p>{Math.round(jobHere.progress * 100)}%</p>}
          {!busy && lastError.value && <p class="small" style={{ color: 'var(--danger)' }}>{lastError.value}</p>}
          {!busy && (
            <button class="btn btn-primary" onClick={() => requestJob(isTr ? 'tr:en' : 'edit')}>
              <Icon name="sparkles" size={18} /> {isTr ? t('translateNow') : t('editNow')}
            </button>
          )}
        </div>
      );
    }
    const conv = tab === 'convert' ? content.convert : undefined;
    return lines.map((text, li) => {
      const isHead = li === 0;
      const segHere = seg && seg.key === ttsKey && seg.line === li ? seg : null;
      const press = longPress(() => {
        setPara({ line: li, text, src: tab === 'raw' ? text : conv ? conv[li]?.src || text : text });
        setSheet('para');
      });
      let inner: preact.ComponentChildren = text;
      if (conv && conv[li] && conv[li].tokens.length && !segHere && !junkMode) {
        inner = renderTokens(conv[li], li);
      } else if (segHere) {
        inner = (
          <>
            {text.slice(0, segHere.start)}
            <mark>{text.slice(segHere.start, segHere.end)}</mark>
            {text.slice(segHere.end)}
          </>
        );
      }
      return isHead ? (
        <h2 key={li} data-line={li} {...(junkMode ? {} : press)}>
          {inner}
        </h2>
      ) : (
        <p key={li} data-line={li} {...(junkMode ? {} : press)} onDblClick={() => !junkMode && startTts(li)}>
          {inner}
        </p>
      );
    });
  };

  const renderTokens = (r: LineResult, li: number) => {
    const out: preact.ComponentChildren[] = [];
    let pos = 0;
    r.tokens.forEach((tk, ti) => {
      if (tk.os > pos) out.push(r.text.slice(pos, tk.os));
      const clickable = tk.kind !== 'punct';
      out.push(
        clickable ? (
          <span
            key={ti}
            class={`tok k-${tk.kind} ${word && word.line === li && word.tok === ti ? 'sel' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              // chạm lần đầu chỉ hiện thanh công cụ; khi thanh đang hiện, chạm vào từ để tra/sửa
              if (!chrome) return setChrome(true);
              setWord({ line: li, tok: ti });
              setSheet('word');
            }}
          >
            {r.text.slice(tk.os, tk.oe)}
          </span>
        ) : (
          r.text.slice(tk.os, tk.oe)
        ),
      );
      pos = tk.oe;
    });
    if (pos < r.text.length) out.push(r.text.slice(pos));
    return out;
  };

  const ttsState = tts.ttsState.value;
  const ttsOnHere = ttsState !== 'stopped' && seg?.key?.startsWith(`${id}|${idx}|`);
  const pos = chs.findIndex((c) => c.idx === idx);
  const openCfg = (p: CfgPane) => (setCfgPane(p), setSheet('config'));
  const togglePlay = () => {
    if (ttsOnHere && ttsState === 'playing') tts.pause();
    else if (ttsOnHere && ttsState === 'paused') tts.resume();
    else startTts(firstVisibleLine());
  };
  /** Dòng đầu tiên đang thấy trên màn hình (bắt đầu nghe từ chỗ đang đọc). */
  const firstVisibleLine = () => {
    const box = bodyRef.current;
    if (!box) return 0;
    const top = box.getBoundingClientRect().top;
    for (const el of box.querySelectorAll<HTMLElement>('[data-line]')) if (el.getBoundingClientRect().bottom > top + 8) return Number(el.dataset.line);
    return 0;
  };
  const onBodyClick = (e: MouseEvent) => {
    if (junkMode || (e.target as Element).closest('button, a, input, textarea, .tok')) return;
    if (window.getSelection()?.toString()) return;
    setTabMenu(false);
    setChrome((c) => !c);
  };
  const onScroll = () => {
    const b = bodyRef.current;
    if (!b) return;
    const max = b.scrollHeight - b.clientHeight;
    setScrollPct(max > 0 ? Math.min(1, b.scrollTop / max) : 1);
    if (ttsOnHere && !follow) {
      const m = b.querySelector('mark');
      if (m) {
        const r = m.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        setTtsOff(r.bottom < br.top || r.top > br.bottom);
      }
    }
  };
  const scrollToTts = () => {
    bodyRef.current?.querySelector('mark')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFollow(true);
    setTtsOff(false);
  };
  const fmtPct = (x: number) => `${(x * 100).toFixed(1).replace('.', lang.value === 'vi' ? ',' : '.')}%`;
  const bookPct = chs.length ? (pos + 1) / chs.length : 0;
  const shownPos = slide ?? pos;
  const shownCh = chs[shownPos];
  const chHead = (!loading && tab !== 'raw' && lines[0]) || chTitle;
  const shownTitle = slide === null ? chHead : shownCh ? (story.lang === 'zh' ? shownCh.viTitle || shownCh.title : shownCh.title) : chTitle;
  const tabLabel = tabs.find((x) => x.v === tab)?.label || '';
  const linePct = ttsOnHere && seg && lines.length > 1 ? tts.progress() : 0;

  return (
    <div class={`reader ${s.paper ? 'paper' : ''} ${chrome ? 'chrome' : ''}`}>
      <div class="rd-stat top">{chHead}</div>
      {junkMode && (
        <div class="junk-bar">
          <Icon name="eraser" size={16} /> <span class="grow">{t('junkModeHint')}</span>
          <button class="btn btn-sm btn-ghost" onClick={() => (setJunkMode(false), setSel(null))}>
            {t('done')}
          </button>
        </div>
      )}
      <div
        class="reader-body"
        ref={bodyRef}
        onClick={onBodyClick}
        onScroll={onScroll}
        onTouchStart={() => ttsOnHere && setFollow(false)}
        onWheel={() => ttsOnHere && setFollow(false)}
      >
        <article
          class={`prose ${s.fontFamily === 'sans' ? 'sans' : ''}`}
          style={{ fontSize: `${s.fontSize}px`, lineHeight: s.lineHeight }}
          lang={tab === 'raw' && story.lang === 'zh' ? 'zh' : tab === 'tr' ? 'en' : 'vi'}
        >
          {renderBody()}
          {!loading && tab === 'edit' && content.edit && (
            <div class="row" style={{ justifyContent: 'center', marginTop: 24, fontFamily: 'var(--font-ui)' }}>
              <button class="btn btn-sm btn-ghost" onClick={() => setSheet('edit')}>
                <Icon name="pen" size={16} /> {t('editText')}
              </button>
              <button class="btn btn-sm btn-ghost" onClick={() => reportContent(story, ch)}>
                <Icon name="flag" size={16} /> {t('reportContent')}
              </button>
            </div>
          )}
          {!loading && (
            <div class="row" style={{ justifyContent: 'space-between', margin: '32px 0 8px', fontFamily: 'var(--font-ui)' }}>
              <button class="btn btn-soft" onClick={() => goChapter(-1)} disabled={chs[0]?.idx === idx}>
                <Icon name="chevronLeft" size={18} /> {t('prevChapter')}
              </button>
              <button class="btn btn-primary" onClick={() => goChapter(1)} disabled={chs[chs.length - 1]?.idx === idx}>
                {t('nextChapter')} <Icon name="chevronRight" size={18} />
              </button>
            </div>
          )}
        </article>
      </div>
      <div class="rd-stat bottom">
        <span>
          {pos + 1}/{chs.length}
        </span>
        <span>{fmtPct(scrollPct)}</span>
      </div>

      {ttsOnHere && ttsOff && !follow && !chrome && (
        <button class="rd-follow" onClick={scrollToTts}>
          {t('rdScrollToTts')}
        </button>
      )}

      {chrome && (
        <>
          <div class="rd-top">
            <div class="rd-top-row">
              <button class="icon-btn plain" onClick={back} aria-label={t('back')}>
                <Icon name="close" />
              </button>
              <div class="grow" />
              {(jobHere || job) && (
                <span class="chip" title={job?.label}>
                  <ProgressRing p={job?.progress || 0.02} size={18} />
                  {queue.value.length ? `+${queue.value.length}` : ''}
                </span>
              )}
            </div>
            <div class="rd-title">
              <b>{title}</b>
              <button onClick={() => setSheet('toc')}>
                <span>{chHead || '…'}</span> <Icon name="chevronDown" size={14} />
              </button>
            </div>
          </div>
          {tabs.length > 1 && (
            <div class="rd-pills">
              <button class="rd-pill" onClick={() => setTabMenu(!tabMenu)}>
                <span class="rd-pill-ic">
                  <Icon name="book" size={15} />
                </span>
                {tabLabel} <Icon name="chevronDown" size={14} />
              </button>
              {tabMenu && (
                <div class="rd-menu">
                  {tabs.map((x) => (
                    <button key={x.v} class={x.v === tab ? 'on' : ''} onClick={() => (tts.stop(), setTab(x.v), setTabMenu(false))}>
                      {x.label}
                      {x.v === tab && <Icon name="check" size={16} stroke={2.4} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div class="rd-bottom">
            <div class="rd-prog">
              <span class="pct">{fmtPct(slide !== null && chs.length ? (slide + 1) / chs.length : bookPct)}</span>
              <span class="ttl">{shownTitle}</span>
            </div>
            <div class="rd-slide">
              <button onClick={() => goChapter(-1)} disabled={pos <= 0}>
                {t('rdPrev')}
              </button>
              <input
                type="range"
                min={0}
                max={Math.max(0, chs.length - 1)}
                value={shownPos}
                aria-label={t('chapterList')}
                onInput={(e) => setSlide(+(e.target as HTMLInputElement).value)}
                onChange={(e) => {
                  const v = +(e.target as HTMLInputElement).value;
                  setSlide(null);
                  if (chs[v] && v !== pos) go({ name: 'reader', id, idx: chs[v].idx }, true);
                }}
              />
              <button onClick={() => goChapter(1)} disabled={pos >= chs.length - 1}>
                {t('rdNext')}
              </button>
            </div>
            <div class="rd-acts">
              <button onClick={() => setSheet('toc')} aria-label={t('chapterList')}>
                <Icon name="list" size={24} />
                <span>{t('chapterList')}</span>
              </button>
              <button class={ttsOnHere ? 'on' : ''} onClick={() => (ttsOnHere ? setPlayer(true) : startTts(firstVisibleLine()))} aria-label={t('rdListen')}>
                <Icon name="headphones" size={24} />
                <span>{t('rdListen')}</span>
              </button>
              <button onClick={() => openCfg('display')} aria-label={t('cfgDisplay')}>
                <Icon name="type" size={24} />
                <span>{t('cfgDisplay')}</span>
              </button>
            </div>
          </div>
        </>
      )}

      {ttsOnHere && !player && (
        <div class="tts-bubble">
          <button class="tb-cover" onClick={() => setPlayer(true)} aria-label={t('rdPlayer')}>
            {story.cover ? <img src={story.cover} alt="" referrerpolicy="no-referrer" /> : <span>{title}</span>}
          </button>
          <button class="tb-play" onClick={togglePlay} aria-label={ttsState === 'playing' ? t('ttsPause') : t('ttsPlay')}>
            <Ring p={linePct} />
            <Icon name={ttsState === 'playing' ? 'pause' : 'play'} size={18} />
          </button>
          <button onClick={() => tts.skip(1)} aria-label={t('rdForward')}>
            <Icon name="forward" size={20} />
          </button>
          <button onClick={() => tts.stop()} aria-label={t('ttsStop')}>
            <Icon name="close" size={20} />
          </button>
        </div>
      )}

      {player && (
        <div class="player">
          <div class="pl-top">
            <button class="icon-btn" onClick={() => setPlayer(false)} aria-label={t('close')}>
              <Icon name="chevronDown" />
            </button>
            <div class="grow" />
            <button class="icon-btn" onClick={() => (tts.stop(), setPlayer(false))} aria-label={t('ttsStop')}>
              <Icon name="close" />
            </button>
          </div>
          <div class="pl-cover">
            <Cover title={title} src={story.cover} seal={story.lang === 'zh' ? '書' : '✦'} />
          </div>
          <div class="pl-name">{title}</div>
          <input
            class="pl-seek"
            type="range"
            min={0}
            max={Math.max(1, lines.length - 1)}
            value={ttsOnHere && seg ? seg.line : 0}
            aria-label={t('rdSeek')}
            onChange={(e) => startTts(+(e.target as HTMLInputElement).value)}
          />
          <div class="pl-ch">{chHead}</div>
          <div class="pl-ctrl">
            <button onClick={() => tts.skip(-1)} aria-label={t('rdRewind')}>
              <Icon name="rewind" size={22} />
            </button>
            <button onClick={() => goChapter(-1)} disabled={pos <= 0} aria-label={t('prevChapter')}>
              <Icon name="skipPrev" size={20} />
            </button>
            <button class="pl-play" onClick={togglePlay} aria-label={ttsState === 'playing' ? t('ttsPause') : t('ttsPlay')}>
              <svg viewBox="0 0 100 100" class="pl-wave" aria-hidden="true">
                <path d={WAVE} />
              </svg>
              <Icon name={ttsOnHere && ttsState === 'playing' ? 'pause' : 'play'} size={30} />
            </button>
            <button onClick={() => goChapter(1)} disabled={pos >= chs.length - 1} aria-label={t('nextChapter')}>
              <Icon name="skipNext" size={20} />
            </button>
            <button onClick={() => tts.skip(1)} aria-label={t('rdForward')}>
              <Icon name="forward" size={22} />
            </button>
          </div>
          <div class="pl-tools">
            <button onClick={() => setSheet('toc')}>
              <Icon name="list" />
              <span>{t('chapterList')}</span>
            </button>
            <button class={tts.sleepTimer.value !== null ? 'on' : ''} onClick={() => openCfg('timer')}>
              <Icon name="timer" />
              <span>{sleepLabel()}</span>
            </button>
            <button onClick={() => openCfg('voice')}>
              <Icon name="gauge" />
              <span>{`${+s.ttsRate.toFixed(1)}x`}</span>
            </button>
            <button onClick={() => openCfg('display')}>
              <Icon name="type" />
              <span>{t('cfgDisplay')}</span>
            </button>
          </div>
        </div>
      )}

      {sheet === 'toc' && (
        <Sheet onClose={() => setSheet('')} title={t('chapterList')}>
          <ChapterList
            story={story}
            chapters={chs}
            current={idx}
            onOpen={(i) => {
              setSheet('');
              go({ name: 'reader', id, idx: i }, true);
            }}
          />
        </Sheet>
      )}
      {sheet === 'config' && (
        <ConfigSheet
          pane={cfgPane}
          onClose={() => setSheet('')}
          ttsLang={tab === 'tr' ? 'en' : 'vi'}
          tools={
            <div class="cfg-tools">
              {story.lang === 'zh' && (
                <button onClick={() => setSheet('ner')}>
                  <Icon name="userSearch" size={18} /> {t('nerChapter')}
                </button>
              )}
              <button
                class={junkMode ? 'on' : ''}
                onClick={() => {
                  const on = !junkMode;
                  setJunkMode(on);
                  setSel(null);
                  setSheet('');
                  setChrome(false);
                  if (on) toast(t('junkModeHint'));
                }}
              >
                <Icon name="eraser" size={18} /> {t('junkMode')}
              </button>
            </div>
          }
        />
      )}
      {sheet === 'ner' && ch && (
        <NerSheet
          story={story}
          positions={[chs.findIndex((c) => c.idx === idx)]}
          autoRun
          onClose={() => setSheet('')}
          onSaved={async () => {
            if (dictReady.value) {
              const conv = await convertChapter(story, ch);
              setContent((c) => ({ ...c, convert: conv }));
            }
          }}
        />
      )}
      {sel && junkMode && (
        <div class="sel-pop" style={{ left: `${Math.max(90, Math.min(window.innerWidth - 90, sel.x))}px`, top: `${Math.max(70, sel.y - 52)}px` }}>
          <button class="btn btn-sm btn-danger" onMouseDown={(e) => e.preventDefault()} onClick={() => void removeJunk(sel)}>
            <Icon name="eraser" size={16} /> {t('removeJunk')}
          </button>
        </div>
      )}
      {sheet === 'word' && word && content.convert && (
        <WordSheet
          story={story}
          line={content.convert[word.line]}
          tok={word.tok}
          onClose={() => (setSheet(''), setWord(null))}
          onSaved={async () => {
            setSheet('');
            setWord(null);
            if (ch) setContent((c) => ({ ...c }));
            if (ch) {
              const conv = await convertChapter(story, ch);
              setContent((c) => ({ ...c, convert: conv }));
            }
            toast(t('wordSaved'));
          }}
        />
      )}
      {sheet === 'para' && para && (
        <ParaSheet
          para={para}
          canJunk={tab === 'raw' || tab === 'convert'}
          onClose={() => setSheet('')}
          onListen={() => (setSheet(''), startTts(para.line))}
          onReport={() => reportContent(story, ch)}
        />
      )}
      {sheet === 'edit' && ch && content.edit && (
        <EditSheet
          lines={content.edit}
          onClose={() => setSheet('')}
          onSave={async (ls) => {
            const fixed = await saveEdited(story, ch, ls, true);
            await deleteText(story.id, ch.idx, 'tr:en');
            setContent((c) => ({ ...c, edit: fixed, tr: null }));
            setSheet('');
            toast(t('saved'));
          }}
        />
      )}
    </div>
  );
}

function longPress(fn: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let moved = false;
  return {
    onTouchStart: () => {
      moved = false;
      timer = setTimeout(() => !moved && fn(), 550);
    },
    onTouchMove: () => {
      moved = true;
      clearTimeout(timer);
    },
    onTouchEnd: () => clearTimeout(timer),
    onContextMenu: (e: Event) => {
      e.preventDefault();
      fn();
    },
  };
}

function reportContent(story: Story, ch?: Chapter) {
  const subject = encodeURIComponent(t('reportSubject'));
  const body = encodeURIComponent(`${story.name} / ${story.viName}\n${ch ? `#${ch.number} ${ch.title}` : ''}\n\n`);
  window.open(`mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${body}`, '_system');
}

/** Nội dung một chương theo tab đang đọc (dùng cho TTS đọc tiếp, không cần giao diện). */
async function chapterLines(story: Story, c: Chapter, tab: Tab): Promise<string[]> {
  if (tab === 'tr') return (await getText(story.id, c.idx, 'tr:en')) || (await getText(story.id, c.idx, 'edit')) || [];
  if (tab === 'raw') return [sourceHeading(story, c), ...(await ensureSource(story, c))];
  if (tab === 'edit') {
    const e = await getText(story.id, c.idx, 'edit');
    if (e && e.length) return e;
  }
  if (story.lang === 'zh' && !dictReady.value) return [];
  return (await convertChapter(story, c)).map((r) => r.text);
}

const SLEEP_OPTS = [15, 30, 45, 60, 90, 120];

/** Cấu hình màn đọc: Hiển thị (chữ, giãn dòng, phông, chế độ) · Giọng đọc · Hẹn giờ tắt. */
type CfgPane = 'display' | 'voice' | 'timer';

function sleepLabel() {
  const v = tts.sleepTimer.value;
  if (v === 'chapter') return t('sleepEndChapter');
  if (typeof v === 'number') return t('minutes', { m: Math.max(0, Math.ceil((v - Date.now()) / 60000)) });
  return t('cfgTimer');
}

/** Viền tiến độ quanh nút phát của bong bóng nghe. */
function Ring({ p }: { p: number }) {
  const r = 20;
  const c = 2 * Math.PI * r;
  return (
    <svg class="tb-ring" viewBox="0 0 44 44" aria-hidden="true">
      <circle cx="22" cy="22" r={r} />
      <circle cx="22" cy="22" r={r} class="on" stroke-dasharray={c} stroke-dashoffset={c * (1 - p)} />
    </svg>
  );
}

/** Nút phát hình bông (9 cánh) của trình nghe. */
const WAVE = (() => {
  const pts: string[] = [];
  for (let i = 0; i <= 180; i++) {
    const a = (i / 180) * Math.PI * 2;
    const r = 44 + 4 * Math.cos(9 * a);
    pts.push(`${(50 + r * Math.cos(a)).toFixed(2)},${(50 + r * Math.sin(a)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
})();

function ConfigSheet({ onClose, ttsLang, pane: initial = 'display', tools }: { onClose: () => void; ttsLang: 'vi' | 'en'; pane?: CfgPane; tools?: preact.ComponentChildren }) {
  const s = settings.value;
  const [pane, setPane] = useState<CfgPane>(initial);
  const [custom, setCustom] = useState('');
  const setCustomSleep = () => {
    const m = Math.round(Number(custom));
    if (!(m >= 1 && m <= 1440)) return toast(t('sleepCustomBad'));
    tts.setSleep(m);
    setCustom('');
    toast(t('sleepLeft', { m }));
  };
  const [vlist, setVlist] = useState<{ name: string; lang: string; i: number }[]>([]);
  const [, setNow] = useState(Date.now());
  useEffect(() => {
    void tts.voices().then((vs) => setVlist(vs.map((v, i) => ({ name: v.name, lang: v.lang, i })).filter((v) => v.lang.toLowerCase().startsWith(ttsLang))));
  }, [ttsLang]);
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(h);
  }, []);
  const timer = tts.sleepTimer.value;
  const left = typeof timer === 'number' ? Math.max(0, Math.ceil((timer - Date.now()) / 60000)) : 0;
  return (
    <Sheet onClose={onClose} title={t('readerSettings')}>
      <div style={{ marginBottom: 16 }}>
        <Seg
          value={pane}
          onChange={setPane}
          options={[
            { v: 'display', label: <><Icon name="type" size={16} /> {t('cfgDisplay')}</> },
            { v: 'voice', label: <><Icon name="speaker" size={16} /> {t('cfgVoice')}</> },
            { v: 'timer', label: <><Icon name="timer" size={16} /> {t('cfgTimer')}</> },
          ]}
        />
      </div>
      {pane === 'display' && (
        <div class="stack" style={{ gap: 18 }}>
          {tools}
          <div class="field">
            <label>
              {t('fontSize')} · {s.fontSize}px
            </label>
            <input type="range" min={14} max={30} value={s.fontSize} onInput={(e) => patchSettings({ fontSize: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="field">
            <label>
              {t('lineHeight')} · {s.lineHeight.toFixed(2)}
            </label>
            <input type="range" min={1.3} max={2.4} step={0.05} value={s.lineHeight} onInput={(e) => patchSettings({ lineHeight: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="field">
            <label>{t('fontFamily')}</label>
            <Seg value={s.fontFamily} onChange={(v) => patchSettings({ fontFamily: v })} options={[{ v: 'serif', label: t('fontSerif') }, { v: 'sans', label: t('fontSans') }]} />
          </div>
          <div class="field">
            <label>{t('theme')}</label>
            <Seg
              value={s.theme}
              onChange={(v) => patchSettings({ theme: v })}
              options={[
                { v: 'light', label: <><Icon name="sun" size={16} /> {t('themeLight')}</> },
                { v: 'dark', label: <><Icon name="moon" size={16} /> {t('themeDark')}</> },
              ]}
            />
          </div>
          <div class="row">
            <span class="grow">{t('paper')}</span>
            <Switch on={s.paper} onChange={(v) => patchSettings({ paper: v })} />
          </div>
        </div>
      )}
      {pane === 'voice' && (
        <div class="stack" style={{ gap: 18 }}>
          <div class="field">
            <label>{t('ttsVoice')}</label>
            <select class="select" value={String(s.ttsVoice)} onChange={(e) => patchSettings({ ttsVoice: +(e.target as HTMLSelectElement).value })}>
              <option value="-1">{t('ttsVoiceDefault')}</option>
              {vlist.map((v) => (
                <option key={v.i} value={v.i}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </div>
          <div class="field">
            <label>
              {t('ttsRate')} · {s.ttsRate.toFixed(1)}×
            </label>
            <input type="range" min={0.5} max={8} step={0.1} value={s.ttsRate} onInput={(e) => patchSettings({ ttsRate: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="field">
            <label>
              {t('ttsPitch')} · {s.ttsPitch.toFixed(1)}
            </label>
            <input type="range" min={0.5} max={2} step={0.1} value={s.ttsPitch} onInput={(e) => patchSettings({ ttsPitch: +(e.target as HTMLInputElement).value })} />
          </div>
          <div class="row">
            <span class="grow">{t('ttsAutoNext')}</span>
            <Switch on={s.ttsAutoNext} onChange={(v) => patchSettings({ ttsAutoNext: v })} />
          </div>
          <span class="tiny faint">{t('ttsBackgroundHint')}</span>
        </div>
      )}
      {pane === 'timer' && (
        <div class="stack" style={{ gap: 14 }}>
          <div class="small muted">
            {timer === 'chapter' ? t('sleepEndChapterOn') : typeof timer === 'number' ? t('sleepLeft', { m: left }) : t('sleepOff')}
          </div>
          <div class="chips">
            {SLEEP_OPTS.map((m) => (
              <button key={m} class={`chip-btn ${typeof timer === 'number' && left > 0 && Math.abs(left - m) < 1 ? 'on' : ''}`} onClick={() => tts.setSleep(m)}>
                {t('minutes', { m })}
              </button>
            ))}
            <button class={`chip-btn ${timer === 'chapter' ? 'on' : ''}`} onClick={() => tts.setSleep('chapter')}>
              {t('sleepEndChapter')}
            </button>
          </div>
          <div class="sleep-custom">
            <input
              class="input"
              type="number"
              inputMode="numeric"
              min={1}
              max={1440}
              value={custom}
              placeholder={t('sleepCustom')}
              onInput={(e) => setCustom((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => e.key === 'Enter' && setCustomSleep()}
            />
            <span class="unit">{t('sleepMinUnit')}</span>
            <button class="btn btn-primary" onClick={setCustomSleep} disabled={!custom}>
              {t('sleepSet')}
            </button>
          </div>
          {timer !== null && (
            <button class="btn btn-ghost" onClick={() => tts.setSleep(null)}>
              {t('sleepCancel')}
            </button>
          )}
        </div>
      )}
    </Sheet>
  );
}

function WordSheet({ story, line, tok, onClose, onSaved }: { story: Story; line: LineResult; tok: number; onClose: () => void; onSaved: () => void }) {
  const tk = line.tokens[tok];
  const src = line.src.slice(tk.ss, tk.se);
  const [meaning, setMeaning] = useState(line.text.slice(tk.os, tk.oe));
  const [info, setInfo] = useState<Record<string, string | null>>({});
  useEffect(() => {
    void (async () => {
      const r: Record<string, string | null> = {};
      for (const tb of ['name', 'pronoun', 'vp'] as const) r[tb] = await dictStore.get(tb, src);
      const pa = await dictStore.phienAm();
      r.phienam = [...src].map((c) => firstMeaning(pa.get(c) || '')).filter(Boolean).join(' ') || null;
      setInfo(r);
    })();
  }, [src]);
  const saveStory = async () => {
    await putNames([{ storyId: story.id, han: src, vi: meaning.trim(), pinyin: pinyinName(src, true), type: 'PER', count: 1 }]);
    onSaved();
  };
  const saveTable = async (tb: 'name' | 'vp') => {
    await dictStore.setUser(tb, src, meaning.trim());
    onSaved();
  };
  const kindKey = `kind_${tk.kind as Kind}` as Key;
  return (
    <Sheet onClose={onClose} title={t('wordTitle')}>
      <div class="stack">
        <dl class="kv">
          <dt>{t('wordSource')}</dt>
          <dd style={{ fontSize: 20 }} lang="zh">
            {src}
          </dd>
          <dt>{t('wordFrom')}</dt>
          <dd>
            <span class="badge">{t(kindKey)}</span>
          </dd>
          {info.phienam && (
            <>
              <dt>{t('kind_phienam')}</dt>
              <dd>{info.phienam}</dd>
            </>
          )}
          {info.name && (
            <>
              <dt>Names</dt>
              <dd>{info.name}</dd>
            </>
          )}
          {info.pronoun && (
            <>
              <dt>Pronouns</dt>
              <dd>{info.pronoun}</dd>
            </>
          )}
          {info.vp && (
            <>
              <dt>VietPhrase</dt>
              <dd>{info.vp}</dd>
            </>
          )}
        </dl>
        <div class="field">
          <label>{t('wordMeaning')}</label>
          <input class="input" value={meaning} onInput={(e) => setMeaning((e.target as HTMLInputElement).value)} />
        </div>
        <button class="btn btn-primary" onClick={saveStory} disabled={!meaning.trim()}>
          <Icon name="book" size={18} /> {t('wordSaveStory')}
        </button>
        <div class="word-alt">
          <button class="btn btn-ghost btn-sm" onClick={() => saveTable('name')} disabled={!meaning.trim()}>
            {t('wordSaveNames')}
          </button>
          <button class="btn btn-ghost btn-sm" onClick={() => saveTable('vp')} disabled={!meaning.trim()}>
            {t('wordSaveVp')}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function ParaSheet({ para, canJunk, onClose, onListen, onReport }: { para: { text: string; src: string }; canJunk: boolean; onClose: () => void; onListen: () => void; onReport: () => void }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(para.text);
      toast(t('copied'));
    } catch {
      /* bỏ qua */
    }
    onClose();
  };
  const junk = async () => {
    const p = junkPatternFor(para.src);
    await appendLocal('regex_rules.json', [p]);
    if (remote.available()) remote.configAppend('regex_rules.json', [p]).catch(() => {});
    toast(t('junkAdded'));
    onClose();
  };
  return (
    <Sheet onClose={onClose}>
      <p class="muted" style={{ fontFamily: 'var(--font-serif)', margin: '0 0 14px', maxHeight: 120, overflow: 'auto' }}>
        {para.text}
      </p>
      <div class="list">
        <button class="item" onClick={onListen}>
          <span class="ic">
            <Icon name="speaker" size={20} />
          </span>
          <span class="grow t">{t('ttsPlay')}</span>
        </button>
        <button class="item" onClick={copy}>
          <span class="ic teal">
            <Icon name="copy" size={20} />
          </span>
          <span class="grow t">{t('copy')}</span>
        </button>
        {canJunk && (
          <button class="item" onClick={junk}>
            <span class="ic rose">
              <Icon name="trash" size={20} />
            </span>
            <span class="grow t">{t('markJunk')}</span>
          </button>
        )}
        <button class="item" onClick={() => (onReport(), onClose())}>
          <span class="ic gold">
            <Icon name="flag" size={20} />
          </span>
          <span class="grow t">{t('reportContent')}</span>
        </button>
      </div>
    </Sheet>
  );
}

function EditSheet({ lines, onClose, onSave }: { lines: string[]; onClose: () => void; onSave: (l: string[]) => void }) {
  const [text, setText] = useState(lines.join('\n\n'));
  return (
    <Sheet onClose={onClose} title={t('editText')}>
      <textarea class="textarea" style={{ minHeight: '55vh', fontFamily: 'var(--font-serif)', fontSize: 16 }} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
      <div class="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
        <button class="btn btn-ghost" onClick={onClose}>
          {t('cancel')}
        </button>
        <button
          class="btn btn-primary"
          onClick={() =>
            onSave(
              text
                .split(/\n+/)
                .map((l) => l.trim())
                .filter(Boolean),
            )
          }
        >
          <Icon name="check" size={18} /> {t('save')}
        </button>
      </div>
    </Sheet>
  );
}

