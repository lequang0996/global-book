import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon } from './icons';
import { back, go, Sheet, toast, Seg, Switch, ProgressRing } from './kit';
import { ChapterList } from './Story';
import { storyTitle } from './Library';
import { getStory, listChapters, getText, putNames, deleteText, type Chapter, type Story } from '../core/db';
import { convertChapter, ensureSource, sourceHeading, touchStory } from '../core/library';
import { saveEdited } from '../core/editor';
import { autoQueue, enqueue, current, doneJob, queue, lastError } from '../core/queue';
import { settings, patchSettings, readingLang } from '../core/settings';
import { dictReady } from '../core/resources';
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
  const [sheet, setSheet] = useState<'' | 'toc' | 'display' | 'word' | 'para' | 'edit'>('');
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
  }, [story?.id, ch?.idx]);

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
    if (next) go({ name: 'reader', id, idx: next.idx }, true);
  };

  const startTts = (fromLine: number) => {
    const ttsLang = tab === 'tr' ? 'en' : tab === 'raw' && story?.lang === 'zh' ? 'vi' : 'vi';
    tts.speak(ttsKey, lines, fromLine, ttsLang, () => {
      if (!settings.value.ttsAutoNext) return;
      const pos = chs.findIndex((c) => c.idx === idx);
      if (chs[pos + 1]) {
        pendingAutoPlay = true;
        goChapter(1);
      }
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

  const requestJob = (kind: 'edit' | 'tr:en') => {
    if (!remote.available() && !settings.value.geminiKeys.length) {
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
      if (conv && conv[li] && conv[li].tokens.length && !segHere) {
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
        <h2 key={li} {...press}>
          {inner}
        </h2>
      ) : (
        <p key={li} {...press} onDblClick={() => startTts(li)}>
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

  return (
    <div class={`reader ${s.paper ? 'paper' : ''}`}>
      <div class="reader-top">
        <button class="icon-btn plain" onClick={back} aria-label={t('back')}>
          <Icon name="back" />
        </button>
        <div class="ttl">
          <b>{chTitle || '…'}</b>
          <small>{title}</small>
        </div>
        {(jobHere || job) && (
          <span class="chip" title={job?.label}>
            <ProgressRing p={job?.progress || 0.02} size={18} />
            {queue.value.length ? `+${queue.value.length}` : ''}
          </span>
        )}
        <button class="icon-btn plain" onClick={() => setSheet('toc')} aria-label={t('chapterList')}>
          <Icon name="list" />
        </button>
        <button class="icon-btn plain" onClick={() => setSheet('display')} aria-label={t('readerSettings')}>
          <Icon name="type" />
        </button>
      </div>
      <div class="reader-tabs">
        <Seg value={tab} onChange={(v) => (tts.stop(), setTab(v))} options={tabs.map((x) => ({ v: x.v, label: x.label }))} />
      </div>
      <div class="reader-body" ref={bodyRef}>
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
      <div class="reader-bottom">
        <button class="icon-btn" onClick={() => goChapter(-1)} aria-label={t('prevChapter')}>
          <Icon name="chevronLeft" />
        </button>
        <button
          class="icon-btn play"
          onClick={() => {
            if (ttsOnHere && ttsState === 'playing') tts.pause();
            else if (ttsOnHere && ttsState === 'paused') tts.resume();
            else startTts(0);
          }}
          aria-label={ttsState === 'playing' ? t('ttsPause') : t('ttsPlay')}
        >
          <Icon name={ttsOnHere && ttsState === 'playing' ? 'pause' : 'speaker'} />
        </button>
        {ttsOnHere && (
          <button class="icon-btn" onClick={() => tts.stop()} aria-label={t('ttsStop')}>
            <Icon name="stop" size={18} />
          </button>
        )}
        <button class="icon-btn" onClick={() => goChapter(1)} aria-label={t('nextChapter')}>
          <Icon name="chevronRight" />
        </button>
      </div>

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
      {sheet === 'display' && <DisplaySheet onClose={() => setSheet('')} />}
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

function DisplaySheet({ onClose }: { onClose: () => void }) {
  const s = settings.value;
  return (
    <Sheet onClose={onClose} title={t('readerSettings')}>
      <div class="stack" style={{ gap: 18 }}>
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
        <div class="row">
          <button class="btn btn-ghost grow btn-sm" onClick={() => saveTable('name')} disabled={!meaning.trim()}>
            {t('wordSaveNames')}
          </button>
          <button class="btn btn-ghost grow btn-sm" onClick={() => saveTable('vp')} disabled={!meaning.trim()}>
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

