import { useSecureScreen } from '../core/guard';
import { onChapterChange } from '../core/ads';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { checkHeading } from '../core/editor';
import { t, lang } from '../i18n';
import { Icon } from './icons';
import { back, go, Sheet, toast, Seg, Switch, ProgressRing, Cover, Select, askGeminiKey, TextInput, TextArea } from './kit';
import { ChapterList } from './Story';
import { NerSheet } from './NerSheet';
import { storyTitle } from './Library';
import { getStory, listChapters, getText, putNames, type Chapter, type Story } from '../core/db';
import { ChallengeError } from '../core/web/webpage';
import { convertChapter, ensureSource, sourceHeading, touchStory, sourceIfAvailable, reorderOn } from '../core/library';
import { dropStory, autoQueue, enqueue, active, doneJob, queue, lastError, lastErrorAt } from '../core/queue';
import { settings, patchSettings, readingLang, translating, trKind, isPremium, canChooseReadLang, needsGemini, canEdit } from '../core/settings';
import { langInfo, READ_LANGS } from '../core/langs';
import { tx } from '../core/metaTr';
import { setTheme, themeLabel } from './Unlock';
import { dictReady, lacReady, resStatus, resPercent, fmtMB } from '../core/resources';
import { autoNames } from '../core/ner/analyze';
import { dictStore, firstMeaning } from '../core/qt/dict';
import { toSimplified, type LineResult, type Kind, type Token } from '../core/qt/engine';
import { pinyinName } from '../core/ner/names';
import { addLocalJunk, removeLocalJunk, appConfig, localJunk, localFix, addLocalFix, removeLocalFix, applyLocalFix } from '../core/config';
import { junkPatternFor, compileJunk, JunkCleaner } from '../core/postprocess';
import { bgHint } from './bgHint';
import * as tts from '../core/tts';
import { Ring } from './TtsMini';
import { reportTarget } from './Report';
import type { Key } from '../i18n';

type Tab = 'raw' | 'convert' | 'edit' | 'tr';

interface Content {
  raw?: string[];
  convert?: LineResult[];
  edit?: string[] | null;
  tr?: string[] | null;
}

let pendingAutoPlay = false;

const hasGeminiKey = () => settings.value.geminiKeys.some((k) => k.trim());
/** truyện đang mở (để biết tab Biên tập có cần Gemini không) */
let gateStory: Story | null = null;
/** Tab Bản dịch (và Biên tập của truyện không phải tiếng Trung) cần API key; truyện Trung biên tập bằng HachimiMT trên máy. */
const gateWhy = (v: Tab): '' | 'key' => (v !== 'edit' && v !== 'tr' ? '' : needsGemini(gateStory, v) && !hasGeminiKey() ? 'key' : '');
const gateTab = (v: Tab): Tab => (gateWhy(v) || ((v === 'edit' || v === 'tr') && !canEdit(gateStory)) ? 'convert' : v);
const gateGo = (_v: Tab) => void askGeminiKey(t('needGeminiKey'), t('enterGeminiKey'));
/** Tab người dùng tự chọn cho từng truyện: sang chương khác vẫn giữ đúng tab đó (không tự đổi Convert ↔ Biên tập). */
const tabKey = (id: string) => `gb.tab.${id}`;
const savedTab = (id: string): Tab | null => {
  try {
    const v = localStorage.getItem(tabKey(id));
    return v === 'raw' || v === 'convert' || v === 'edit' || v === 'tr' ? v : null;
  } catch {
    return null;
  }
};
const saveTab = (id: string, v: Tab) => {
  try {
    localStorage.setItem(tabKey(id), v);
  } catch {
    /* bỏ qua */
  }
};

export function Reader({ id, idx }: { id: string; idx: number }) {
  useSecureScreen(); // không cho chụp / quay màn hình nội dung chương
  const [story, setStory] = useState<Story | null>(null);
  const [chs, setChs] = useState<Chapter[]>([]);
  // đang nghe chính chương này (vd. TTS vừa tự sang chương, hoặc mở lại từ bong bóng) -> mở đúng chế độ xem đang đọc
  const [tab, setTabRaw] = useState<Tab>(() => {
    const k = tts.ttsState.value !== 'stopped' ? tts.ttsSeg.value?.key || '' : '';
    const [sid, sidx, stab] = k.split('|');
    if (sid === id && Number(sidx) === idx && stab) return gateTab(stab as Tab);
    const saved = savedTab(id);
    // đã chọn bản dịch nhưng nay đọc tiếng Việt (hoặc ngược lại): về bản tương ứng
    if (saved && !(saved === 'tr' && !translating()) && !(saved === 'edit' && translating())) return gateTab(saved);
    return gateTab(translating() ? 'tr' : 'edit');
  });
  // tab Biên tập / Bản dịch cần API key Gemini: chưa có thì ở lại Convert
  const setTab = (v: Tab | ((c: Tab) => Tab)) => setTabRaw((c) => gateTab(typeof v === 'function' ? v(c) : v));
  const [content, setContent] = useState<Content>({});
  const [err, setErr] = useState('');
  const [needVerify, setNeedVerify] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sheet, setSheet] = useState<'' | 'toc' | 'config' | 'word' | 'ner' | 'junk' | 'fixes' | 'lang'>('');
  const [fix, setFix] = useState<{ from: string; to: string } | null>(null);
  const [find, setFind] = useState<string | null>(null);
  const [findAt, setFindAt] = useState(0);
  const [findN, setFindN] = useState(0);
  const [cfgPane, setCfgPane] = useState<CfgPane>('display');
  const [chrome, setChrome] = useState(false);
  const [tabMenu, setTabMenu] = useState(false);
  const [player, setPlayer] = useState(false);
  const [scrollPct, setScrollPct] = useState(0);
  const [slide, setSlide] = useState<number | null>(null);
  const [follow, setFollow] = useState(true);
  const [ttsOff, setTtsOff] = useState(false);
  const [sel, setSel] = useState<{ line: number; text: string; src: string; x: number; top: number; bottom: number } | null>(null);
  const [word, setWord] = useState<{ src: string; meaning: string; kind?: Kind; line?: number; tok?: number } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const s = settings.value;
  const ch = chs.find((c) => c.idx === idx);
  const ttsKey = `${id}|${idx}|${tab}`;
  const seg = tts.ttsSeg.value;
  const jobHere = active.value.find((j) => j.storyId === id && j.idx === idx) || null;
  // mục chờ của chương này: chỉ tính khi còn việc thật (bắt buộc làm lại, hoặc chưa có bản biên tập/dịch)
  const queuedHere = queue.value.some((j) => j.storyId === id && j.idx === idx && (j.force || !(j.kind === 'edit' ? content.edit : content.tr)));

  // ---------------------------------------------------------------- tải dữ liệu
  useEffect(() => {
    let alive = true;
    (async () => {
      const st = await getStory(id);
      if (!st || !alive) return;
      gateStory = st;
      setStory(st);
      setTab((c) => c); // truyện không phải tiếng Trung, chưa có key: về tab Convert
      setChs(await listChapters(id));
    })();
    return () => {
      alive = false;
    };
  }, [id]);

  // interactive: chỉ khi người dùng bấm "Xác minh" mới hiện trang xác minh của nguồn (69shuba); đọc bình thường không hiện
  const loadChapter = useCallback(async (interactive = false) => {
    if (!story || !ch) return;
    setLoading(true);
    setErr('');
    setNeedVerify(false);
    const c: Content = {};
    try {
      c.edit = await getText(story.id, ch.idx, 'edit');
      if (c.edit?.length && ch.number) c.edit = checkHeading(c.edit, c.edit[0], ch); // bản cũ có thể còn dòng tiêu đề lặp
      c.tr = translating() ? await getText(story.id, ch.idx, trKind()) : null;
      // giữ nguyên tab đang chọn khi sang chương (chương chưa có bản biên tập thì tab Biên tập hiện trạng thái chờ / nút biên tập)
      const src = await ensureSource(story, ch, true, interactive);
      c.raw = rawView(story, [sourceHeading(story, ch), ...new JunkCleaner(appConfig.value).apply(src)]);
      if (story.lang === 'vi' || dictReady.value) c.convert = await convertChapter(story, ch);
    } catch (e) {
      if (e instanceof ChallengeError) setNeedVerify(true);
      else setErr((e as Error).message || (e as Error).name || String(e));
    }
    setContent(c);
    setLoading(false);
  }, [story, ch?.idx]);

  useEffect(() => {
    if (!story || !ch) return;
    const loaded = loadChapter();
    void touchStory(story, { lastChapter: ch.idx });
    bodyRef.current?.scrollTo({ top: 0 });
    setScrollPct(0);
    setSel(null);
    // phân tích tên chương đang đọc + chương tiếp theo;
    // có tên mới -> convert lại chương hiện tại
    if (story.lang === 'zh' && lacReady.value) {
      const here = ch;
      const reconvert = async (n: number) => {
        if (!n || !dictReady.value) return;
        const conv = await convertChapter(story, here);
        setContent((c) => ({ ...c, convert: conv, raw: c.raw }));
      };
      void (async () => {
        // chương đang đọc + chương tiếp theo
        const pos = chs.findIndex((c) => c.idx === here.idx);
        const two = chs.slice(pos, pos + 2);
        // chương đang đọc: dùng chung lượt tải của trình đọc; chương sau: việc nền (không chen trước thao tác của người dùng)
        for (const c of two) await ensureSource(story, c, true, false, c.idx !== here.idx).catch(() => {});
        const n = await autoNames(story, two.map((c) => c.idx));
        // convert lần đầu (dựng bộ từ điển) có thể xong SAU khi đã lưu tên: chờ nó xong rồi mới convert lại,
        // nếu không bản convert chưa có tên sẽ ghi đè bản đã áp tên
        await loaded;
        await reconvert(n);
      })();
    }
  }, [story?.id, ch?.idx]);

  // mô hình phân tích tên nạp xong SAU khi đã mở chương (lần đầu mở app): phân tích chương đang đọc rồi convert lại
  const lacOk = lacReady.value;
  const lacWas = useRef(lacOk);
  useEffect(() => {
    const was = lacWas.current;
    lacWas.current = lacOk;
    if (was || !lacOk || story?.lang !== 'zh' || !ch) return;
    const here = ch;
    void (async () => {
      const n = await autoNames(story, [here.idx]);
      if (!n || !dictReady.value) return;
      const conv = await convertChapter(story, here);
      setContent((c) => ({ ...c, convert: conv }));
    })();
  }, [lacOk]);

  // biên tập chạy ngầm chỉ khi đang đọc ở Convert / Biên tập (hoặc Bản dịch); xem nguyên văn thì không tự biên tập
  // mở chương khi từ điển chưa sẵn sàng (lần đầu cài, đang tải lại): tải xong thì convert lại chương đang mở
  const dictOk = dictReady.value;
  useEffect(() => {
    if (dictOk && story?.lang === 'zh' && ch && !loading && !content.convert) void loadChapter();
  }, [dictOk]);

  useEffect(() => {
    if (!story || !ch || tab === 'raw') return;
    void autoQueue(story, ch.idx);
  }, [story?.id, ch?.idx, tab]);

  // TTS tự sang chương (kể cả khi ở nền) -> giao diện mở theo.
  // Chỉ theo khi TTS VỪA sang chương (n tăng) và đang nghe; không chạy lúc mở trình đọc, nếu không giá trị cũ của lần nghe trước
  // kéo người dùng về chương cũ mỗi khi mở chương khác (không xem lại được chương thấp hơn)
  const ttsN = useRef(tts.ttsChapter.peek()?.n ?? 0);
  useEffect(() => {
    const c = tts.ttsChapter.value;
    if (!c || c.n === ttsN.current) return;
    ttsN.current = c.n;
    if (tts.ttsState.peek() === 'stopped') return;
    const [sid, sidx, stab] = c.key.split('|');
    if (sid === id && Number(sidx) !== idx) {
      if (stab) setTab(stab as Tab);
      go({ name: 'reader', id, idx: Number(sidx) }, true);
    }
  }, [tts.ttsChapter.value]);

  // bôi đen -> thanh công cụ (tra từ, nghe, phân tích tên, xoá rác)
  useEffect(() => {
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
      if (conv && conv.tokens.length) src = srcSpan(conv, start, end);
      const rect = range.getBoundingClientRect();
      setSel({ line: li, text: txt, src, x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom });
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
  }, [tab, content]);

  // chương hiện tại vừa biên tập/dịch xong -> tải lại
  useEffect(() => {
    const d = doneJob.value;
    if (d && d.storyId === id && d.idx === idx) {
      void (async () => {
        const edit = await getText(id, idx, 'edit');
        const tr = translating() ? await getText(id, idx, trKind()) : null;
        setContent((c) => ({ ...c, edit, tr }));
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

  // rời màn hình đọc: vẫn nghe tiếp (bong bóng hiện trên toàn app), chỉ dừng khi bấm ✕ ở bong bóng

  const lines: string[] = (() => {
    if (tab === 'raw') return content.raw || [];
    if (tab === 'convert') return (content.convert || []).map((r) => r.text);
    const own0 = tab === 'edit' ? content.edit : content.tr;
    // tab Biên tập: áp các chỗ người dùng tự sửa trên máy này (localFix)
    const own = own0 && tab === 'edit' ? applyLocalFix(own0) : own0;
    if (!own || !localJunk.value.length) return own || [];
    return [own[0], ...new JunkCleaner({ junk: localJunk.value, stripLines: [] }).apply(own.slice(1))];
  })();

  // tìm chữ trong chương: tô các chỗ khớp (CSS Custom Highlight), cuộn tới chỗ đang chọn
  useEffect(() => {
    const H = (window as any).Highlight;
    const reg = (CSS as any).highlights as Map<string, unknown> | undefined;
    const clear = () => (reg?.delete('gb-find'), reg?.delete('gb-find-cur'));
    const q = (find || '').trim().toLowerCase();
    const box = bodyRef.current?.querySelector('.prose');
    if (!q || !box) return (clear(), setFindN(0));
    const ranges: Range[] = [];
    const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!(n.parentElement as Element | null)?.closest('[data-line]')) continue;
      const txt = (n.textContent || '').toLowerCase();
      for (let at = txt.indexOf(q); at >= 0; at = txt.indexOf(q, at + q.length)) {
        const r = document.createRange();
        r.setStart(n, at);
        r.setEnd(n, at + q.length);
        ranges.push(r);
      }
    }
    setFindN(ranges.length);
    if (!ranges.length) return void clear();
    const cur = ranges[Math.min(findAt, ranges.length - 1)];
    if (H && reg) {
      reg.set('gb-find', new H(...ranges));
      reg.set('gb-find-cur', new H(cur));
    }
    const b = bodyRef.current!;
    const rr = cur.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    if (rr.top < br.top + 90 || rr.bottom > br.bottom - 90) b.scrollTop += rr.top - br.top - b.clientHeight / 3;
    return () => void clear();
  }, [find, findAt, lines.join('\n'), tab]);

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
    const listening = tts.ttsState.value === 'playing';
    void onChapterChange(listening);
    if (listening) {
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
    // chương sau chưa biên tập -> đọc bản convert (key mang đúng chế độ xem để màn đọc mở theo)
    const tb: Tab = tab === 'edit' && !(await getText(story.id, c.idx, 'edit'))?.length ? 'convert' : tab;
    const ls = await chapterLines(story, c, tb);
    if (!ls.length) return null;
    return { key: `${id}|${c.idx}|${tb}`, lines: ls, title: (story.lang === 'zh' ? c.viTitle || c.title : c.title) || storyTitle(story) };
  };

  const startTts = (fromLine: number) => {
    const ttsLang = tab === 'tr' ? readingLang() : 'vi';
    const keyIdx = () => Number((tts.ttsSeg.value?.key || ttsKey).split('|')[1]);
    tts.speak(ttsKey, lines, fromLine, ttsLang, {
      title: chTitle || storyTitle(story!),
      next: (k?: string) => chapterFor(1, k ? Number(k.split('|')[1]) : keyIdx()),
      prev: () => chapterFor(-1, keyIdx()),
    });
    void bgHint();
  };

  const tabs: { v: Tab; label: string }[] = [];
  if (story?.lang === 'zh') tabs.push({ v: 'raw', label: t('tabRaw') });
  tabs.push({ v: 'convert', label: t('tabConvert') });
  if (canEdit(story)) tabs.push({ v: 'edit', label: t('tabEdit') });
  if (translating() && canEdit(story)) tabs.push({ v: 'tr', label: langInfo(readingLang()).native });

  if (!story) return <div class="reader" />;
  /** Báo cáo nội dung AI (tab Biên tập / Bản dịch): gửi qua kênh Góp ý đến nhà phát triển. */
  const openReport = (excerpt = '') => {
    window.getSelection()?.removeAllRanges();
    setSel(null);
    reportTarget.value = {
      story: storyTitle(story),
      chapter: ch ? `${ch.number || ''} ${ch.viTitle || ch.title || ''}`.trim() : '',
      version: tab === 'tr' ? langInfo(readingLang()).native : t('tabEdit'),
      excerpt,
    };
  };
  const title = storyTitle(story);
  const chTitle = ch ? tx(ch.title, story.lang === 'zh' ? ch.viTitle || ch.title : ch.title) : '';

  /** Xoá đoạn bôi đen: thêm mẫu xoá rác RIÊNG của máy này (không gửi lên Drive), áp dụng ngay cho chương đang đọc. */
  const removeJunk = async (x: { line: number; text: string; src: string }) => {
    const useSrc = tab === 'raw' || tab === 'convert';
    const stored = useSrc && ch ? await sourceIfAvailable(story, ch) : [];
    let piece = useSrc ? x.src : x.text;
    if (useSrc && story.lang === 'zh') {
      // bản convert và tab nguyên văn hiện chữ giản thể: lấy lại đúng đoạn nguyên văn (có thể là phồn thể) để mẫu khớp với nguồn đã lưu
      for (const l of stored) {
        const simp = toSimplified(l);
        const at = simp.indexOf(x.src);
        if (at >= 0 && simp.length === l.length) {
          piece = l.slice(at, at + x.src.length);
          break;
        }
      }
    }
    const p = junkPatternFor(piece);
    const rx = compileJunk(p);
    const hay = useSrc ? stored : lines;
    const found = !!rx && hay.some((l) => ((rx[0].lastIndex = 0), rx[0].test(l)));
    await addLocalJunk(p);
    window.getSelection()?.removeAllRanges();
    setSel(null);
    await refreshAfterJunk();
    toast(found ? t('junkRemoved') : t('junkNone'));
  };

  /** Áp lại mẫu xoá rác (chung + riêng) cho chương đang mở, giữ vị trí đọc. */
  const refreshAfterJunk = async () => {
    if (!ch) return;
    const keep = bodyRef.current?.scrollTop ?? 0;
    const stored = await sourceIfAvailable(story, ch);
    const raw = rawView(story, [sourceHeading(story, ch), ...new JunkCleaner(appConfig.value).apply(stored)]);
    const convert = story.lang === 'vi' || dictReady.value ? await convertChapter(story, ch) : content.convert;
    setContent((c) => ({ ...c, raw, convert }));
    requestAnimationFrame(() => bodyRef.current && (bodyRef.current.scrollTop = keep));
  };

  /** Bật/tắt sắp lại trật tự câu cho cả truyện (bản convert), convert lại chương đang mở, giữ vị trí đọc. */
  const toggleReorder = async () => {
    if (!story) return;
    const on = !reorderOn(story);
    const s = await touchStory(story, { reorder: on });
    setStory(s);
    toast(t(on ? 'rdReorderOn' : 'rdReorderOff'));
    if (!ch || !dictReady.value) return;
    const keep = bodyRef.current?.scrollTop ?? 0;
    const convert = await convertChapter(s, ch);
    setContent((c) => ({ ...c, convert }));
    requestAnimationFrame(() => bodyRef.current && (bodyRef.current.scrollTop = keep));
  };

  const requestJob = (kind: 'edit' | `tr:${string}`, force = false) => {
    if (gateWhy(kind === 'edit' ? 'edit' : 'tr')) return gateGo(kind === 'edit' ? 'edit' : 'tr');
    lastError.value = '';
    enqueue([{ storyId: id, idx, kind, ...(force ? { force } : {}) }], true);
    if (force) toast(kind === 'edit' ? t('reEditStarted') : t('reTranslateStarted', { lang: langInfo(kind.slice(3)).native }));
  };

  // ---------------------------------------------------------------- hiển thị
  const renderBody = () => {
    if (loading) return [0, 1, 2, 3, 4, 5].map((i) => <div class="skeleton" key={i} style={{ width: `${90 - (i % 3) * 12}%` }} />);
    if (needVerify && !content.raw)
      return (
        <div class="empty">
          <p>{t('rdNeedVerify')}</p>
          <button class="btn btn-primary" onClick={() => void loadChapter(true)}>
            {t('rdVerify')}
          </button>
        </div>
      );
    if (err) return <div class="empty">{t('loadFailed', { e: err })}</div>;
    if (tab === 'convert' && story.lang === 'zh' && !content.convert)
      return (
        <div class="empty">
          {resStatus.value.state === 'downloading' || resStatus.value.state === 'checking' ? (
            <>
              <div class="spinner" style={{ margin: '0 auto 12px' }} />
              {t('rdDictLoading', { p: resPercent(resStatus.value) })}
              {resStatus.value.totalBytes > 0 && resStatus.value.bytes < resStatus.value.totalBytes && (
                <div class="tiny faint">{t('resMb', { got: fmtMB(resStatus.value.bytes), total: fmtMB(resStatus.value.totalBytes) })}</div>
              )}
            </>
          ) : (
            t('needDict')
          )}
        </div>
      );
    if ((tab === 'edit' && !content.edit) || (tab === 'tr' && !content.tr)) {
      const isTr = tab === 'tr';
      const busy = !!jobHere || queuedHere;
      return (
        <div class="empty">
          <div class="art">{busy ? <ProgressRing p={jobHere?.progress || 0.02} size={72} label={`${Math.round((jobHere?.progress || 0) * 100)}%`} /> : <Icon name="sparkles" size={38} />}</div>
          <h3>{busy ? (isTr ? t('translating', { lang: langInfo(readingLang()).native }) : t('editing')) : isTr ? t('notTranslated', { lang: langInfo(readingLang()).native }) : t('notEdited')}</h3>
          {!busy && <p>{t('notEditedSub')}</p>}
          {!busy && lastError.value && (!lastErrorAt.value || lastErrorAt.value === `${id}|${idx}`) && <p class="small" style={{ color: 'var(--danger)' }}>{lastError.value}</p>}
          {!busy && (
            <button class="btn btn-primary" onClick={() => requestJob(isTr ? trKind() : 'edit')}>
              <Icon name="sparkles" size={18} /> {isTr ? t('translateNow') : t('editNow')}
            </button>
          )}
        </div>
      );
    }
    return lines.map((text, li) => {
      const isHead = li === 0;
      const segHere = seg && seg.key === ttsKey && seg.line === li ? seg : null;
      let inner: preact.ComponentChildren = text;
      if (segHere) {
        inner = (
          <>
            {text.slice(0, segHere.start)}
            <mark>{text.slice(segHere.start, segHere.end)}</mark>
            {text.slice(segHere.end)}
          </>
        );
      }
      return isHead ? (
        <h2 key={li} data-line={li}>
          {inner}
        </h2>
      ) : (
        <p key={li} data-line={li}>
          {inner}
        </p>
      );
    });
  };

  const ttsState = tts.ttsState.value;
  const ttsOnHere = ttsState !== 'stopped' && seg?.key?.startsWith(`${id}|${idx}|`);
  const pos = chs.findIndex((c) => c.idx === idx);
  /** Đổi ngôn ngữ đọc ngay trong trình đọc (cùng cài đặt với Cài đặt → Ngôn ngữ đọc). */
  const chooseLang = (code: string) => {
    setSheet('');
    if (code === readingLang()) return;
    tts.stop();
    if (story) dropStory(story.id); // bỏ các chương đang chờ dịch sang ngôn ngữ cũ
    patchSettings({ readLang: code });
    const v: Tab = code === 'vi' ? 'edit' : 'tr';
    if (gateTab(v) !== v) gateGo(v);
    setTab(v);
    saveTab(id, v);
    void loadChapter();
  };
  const openCfg = (p: CfgPane) => (setCfgPane(p), setSheet('config'));
  /** Bắt đầu nghe: tiếp tục từ câu đã tắt lần trước ở chương này, nếu không thì từ dòng đang thấy. */
  const listenHere = () => {
    const at = tts.resumeLine(id, idx);
    startTts(at !== null && at < lines.length ? at : firstVisibleLine());
  };
  const stopTts = () => tts.close();
  const togglePlay = () => {
    if (ttsOnHere && ttsState === 'playing') tts.pause();
    else if (ttsOnHere && ttsState === 'paused') tts.resume();
    else listenHere();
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
    if ((e.target as Element).closest('button, a, input, textarea')) return;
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
  const shownTitle = slide === null ? chHead : shownCh ? tx(shownCh.title, story.lang === 'zh' ? shownCh.viTitle || shownCh.title : shownCh.title) : chTitle;
  const tabLabel = tabs.find((x) => x.v === tab)?.label || '';
  const linePct = ttsOnHere && seg && lines.length > 1 ? tts.progress() : 0;

  return (
    <div class={`reader ${s.paper ? 'paper' : ''} ${chrome ? 'chrome' : ''}`}>
      <div class="rd-stat top">{chHead}</div>
      <div
        class="reader-body"
        ref={bodyRef}
        onClick={onBodyClick}
        onScroll={onScroll}
        onTouchStart={() => ttsOnHere && setFollow(false)}
        onWheel={() => ttsOnHere && setFollow(false)}
      >
        <article
          class="prose"
          style={{ fontSize: `${s.fontSize}px`, lineHeight: s.lineHeight }}
          lang={tab === 'raw' && story.lang === 'zh' ? 'zh' : tab === 'tr' ? 'en' : 'vi'}
        >
          {renderBody()}
          {!loading && tab === 'edit' && content.edit && (
            <div class="row" style={{ justifyContent: 'center', marginTop: '24px', fontFamily: 'var(--font-ui)' }}>
              <button class="btn btn-sm btn-ghost" disabled={!!jobHere || queuedHere} onClick={() => requestJob('edit', true)}>
                {jobHere || queuedHere ? <span class="spinner sm" /> : <Icon name="sparkles" size={16} />}{' '}
                {jobHere || queuedHere ? t('editing') : t('reEditChapter')}
              </button>
              <button class="btn btn-sm btn-ghost" onClick={() => openReport()}>
                <Icon name="flag" size={16} /> {t('rpChapter')}
              </button>
            </div>
          )}
          {!loading && tab === 'tr' && content.tr && (
            <div class="row" style={{ justifyContent: 'center', marginTop: '24px', fontFamily: 'var(--font-ui)' }}>
              <button class="btn btn-sm btn-ghost" disabled={!!jobHere || queuedHere} onClick={() => requestJob(trKind(), true)}>
                {jobHere || queuedHere ? <span class="spinner sm" /> : <Icon name="sparkles" size={16} />}{' '}
                {jobHere
                  ? `${t('translating', { lang: langInfo(readingLang()).native })} ${Math.round(jobHere.progress * 100)}%`
                  : queuedHere
                    ? t('translating', { lang: langInfo(readingLang()).native })
                    : t('reTranslateChapter')}
              </button>
              <button class="btn btn-sm btn-ghost" onClick={() => openReport()}>
                <Icon name="flag" size={16} /> {t('rpChapter')}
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
              {story.lang === 'zh' && (
                <button
                  class={`icon-btn plain${reorderOn(story) ? ' on' : ''}`}
                  aria-pressed={reorderOn(story)}
                  onClick={() => void toggleReorder()}
                  aria-label={t('rdReorder')}
                  title={t('rdReorder')}
                >
                  <Icon name="reorder" />
                </button>
              )}
              <button class="icon-btn plain" onClick={() => (setChrome(false), setFindAt(0), setFind(find ?? ''))} aria-label={t('rdFind')} title={t('rdFind')}>
                <Icon name="search" />
              </button>
              {story.lang === 'zh' && (
                <button class="icon-btn plain" onClick={() => setSheet('ner')} aria-label={t('rdNames')} title={t('rdNames')}>
                  <Icon name="userSearch" />
                </button>
              )}
              {canEdit(story) && (
                <button class="icon-btn plain" onClick={() => setSheet('fixes')} aria-label={t('rdFixes')} title={t('rdFixes')}>
                  <Icon name="pen" />
                </button>
              )}
              <button class="icon-btn plain" onClick={() => setSheet('junk')} aria-label={t('rdJunk')} title={t('rdJunk')}>
                <Icon name="eraser" />
              </button>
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
                    <button
                      key={x.v}
                      class={x.v === tab ? 'on' : ''}
                      onClick={() => {
                        setTabMenu(false);
                        // chưa có API key: không vào được tab Biên tập / Bản dịch, chuyển thẳng đến chỗ nhập key
                        if (gateTab(x.v) !== x.v) return gateGo(x.v);
                        tts.stop();
                        setTab(x.v);
                        saveTab(id, x.v);
                      }}
                    >
                      {x.label}
                      {x.v === tab && <Icon name="check" size={16} stroke={2.4} />}
                    </button>
                  ))}
                  {canChooseReadLang() && (
                    <>
                      <i class="rd-menu-sep" />
                      <button class="rd-menu-lang" onClick={() => (setTabMenu(false), setSheet('lang'))}>
                        <span>
                          <Icon name="globe" size={16} /> {t('readLang')}
                        </span>
                        <small>{langInfo(readingLang()).native}</small>
                      </button>
                    </>
                  )}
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
                  if (chs[v] && v !== pos) {
                    void onChapterChange(tts.ttsState.value === 'playing');
                    go({ name: 'reader', id, idx: chs[v].idx }, true);
                  }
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
              <button class={ttsOnHere ? 'on' : ''} onClick={() => (ttsOnHere ? setPlayer(true) : listenHere())} aria-label={t('rdListen')}>
                <Icon name="headphones" size={24} />
                <span>{t('rdListen')}</span>
              </button>
              <button onClick={() => openCfg('display')} aria-label={t('readerSettings')}>
                <Icon name="settings" size={24} />
                <span>{t('readerSettings')}</span>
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
          <button onClick={() => tts.skipChapter(1)} aria-label={t('rdNextCh')} disabled={pos >= chs.length - 1}>
            <Icon name="skipNext" size={20} />
          </button>
          <button onClick={stopTts} aria-label={t('ttsStop')}>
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
            <button class="icon-btn" onClick={() => (stopTts(), setPlayer(false))} aria-label={t('ttsStop')}>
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
              <Icon name="settings" />
              <span>{t('readerSettings')}</span>
            </button>
          </div>
        </div>
      )}

      {find !== null && (
        <div class="rd-find">
          <Icon name="search" size={18} />
          <TextInput
            autoFocus
            value={find}
            placeholder={t('rdFindPh')}
            onInput={(e) => (setFind((e.target as HTMLInputElement).value), setFindAt(0))}
            onKeyDown={(e) => e.key === 'Enter' && findN && setFindAt((findAt + (e.shiftKey ? findN - 1 : 1)) % findN)}
          />
          <span class="tiny faint">{find.trim() ? (findN ? `${findAt + 1}/${findN}` : t('findNone')) : ''}</span>
          <button class="icon-btn plain" disabled={!findN} onClick={() => setFindAt((findAt + findN - 1) % findN)} aria-label={t('rdPrev')}>
            <Icon name="chevronUp" size={18} />
          </button>
          <button class="icon-btn plain" disabled={!findN} onClick={() => setFindAt((findAt + 1) % findN)} aria-label={t('rdNext')}>
            <Icon name="chevronDown" size={18} />
          </button>
          <button class="icon-btn plain" onClick={() => setFind(null)} aria-label={t('close')}>
            <Icon name="close" size={18} />
          </button>
        </div>
      )}
      {fix && (
        <Sheet onClose={() => setFix(null)} title={t('fixTitle')}>
          <div class="fix-sheet">
          <p class="small muted" style={{ margin: '0' }}>
            {t('fixHint')}
          </p>
          <div class="field">
            <label>{t('fixFrom')}</label>
            <div class="fix-from">{fix.from}</div>
          </div>
          <div class="field">
            <label>{t('fixTo')}</label>
            <TextArea class="textarea" rows={3} value={fix.to} onInput={(e) => setFix({ ...fix, to: (e.target as HTMLTextAreaElement).value })} />
          </div>
          <button
            class="btn btn-primary btn-block"
            disabled={!fix.from || fix.to.trim() === fix.from}
            onClick={async () => {
              await addLocalFix(fix);
              setFix(null);
              toast(t('fixSaved'));
            }}
          >
            <Icon name="check" size={18} /> {t('fixSave')}
          </button>
          </div>
        </Sheet>
      )}
      {sheet === 'junk' && (
        <Sheet onClose={() => setSheet('')} title={t('junkLocalTitle')}>
          <p class="small muted" style={{ marginTop: '0' }}>
            {t('junkLocalHint')}
          </p>
          {!localJunk.value.length && <div class="empty small">{t('junkLocalEmpty')}</div>}
          <div class="junk-list">
            {localJunk.value.map((p, i) => (
              <div class="junk-row" key={`${i}:${p.pattern}`}>
                <span class="grow" lang={/[一-鿿]/.test(p.note || '') ? 'zh' : undefined}>
                  {p.note || p.pattern || p.regex}
                </span>
                <button
                  class="icon-btn plain"
                  aria-label={t('delete')}
                  onClick={async () => {
                    await removeLocalJunk(i);
                    await refreshAfterJunk();
                    toast(t('junkLocalRemoved'));
                  }}
                >
                  <Icon name="trash" size={18} />
                </button>
              </div>
            ))}
          </div>
        </Sheet>
      )}
      {sheet === 'fixes' && (
        <Sheet onClose={() => setSheet('')} title={t('fixListTitle')}>
          <p class="small muted" style={{ marginTop: '0' }}>
            {t('fixListHint')}
          </p>
          {!localFix.value.length && <div class="empty small">{t('fixListEmpty')}</div>}
          <div class="junk-list">
            {localFix.value.map((f, i) => (
              <div class="junk-row" key={`${i}:${f.from}`}>
                <span class="grow">
                  <s class="faint">{f.from}</s> → {f.to || '∅'}
                </span>
                <button
                  class="icon-btn plain"
                  aria-label={t('delete')}
                  onClick={async () => {
                    await removeLocalFix(i);
                    toast(t('fixRemoved'));
                  }}
                >
                  <Icon name="trash" size={18} />
                </button>
              </div>
            ))}
          </div>
        </Sheet>
      )}
      {sheet === 'lang' && (
        <Sheet title={t('readLang')} onClose={() => setSheet('')}>
          <p class="tiny faint" style={{ margin: '0 0 8px' }}>
            {t('readLangHint')}
          </p>
          <div class="lang-list">
            {READ_LANGS.map((l) => (
              <button key={l.code} class={l.code === readingLang() ? 'on' : ''} onClick={() => chooseLang(l.code)}>
                <span>{l.native}</span>
                {l.code === readingLang() && <Icon name="check" size={16} stroke={2.4} />}
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {sheet === 'toc' && (
        <Sheet onClose={() => setSheet('')} title={`${t('chapterList')} · ${chs.length}`} tall>
          <ChapterList
            story={story}
            chapters={chs}
            current={idx}
            onOpen={(i) => {
              setSheet('');
              if (i !== idx) void onChapterChange(tts.ttsState.value === 'playing');
              go({ name: 'reader', id, idx: i }, true);
            }}
          />
        </Sheet>
      )}
      {sheet === 'config' && (
        <ConfigSheet
          pane={cfgPane}
          onClose={() => setSheet('')}
          ttsLang={tab === 'tr' ? readingLang() : 'vi'}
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
      {sel && !sheet && (
        <div
          class="sel-bar"
          style={{
            left: `${Math.max(150, Math.min(window.innerWidth - 150, sel.x))}px`,
            top: `${sel.bottom + 64 < window.innerHeight ? sel.bottom + 12 : Math.max(12, sel.top - 64)}px`,
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {(tab === 'convert' || tab === 'raw') && (
            <button
              onClick={() => {
                setWord({ src: sel.src, meaning: tab === 'raw' ? '' : sel.text });
                setSheet('word');
                window.getSelection()?.removeAllRanges();
              }}
            >
              <Icon name="search" size={18} />
              <span>{t('selLookup')}</span>
            </button>
          )}
          <button onClick={() => (window.getSelection()?.removeAllRanges(), setSel(null), startTts(sel.line))}>
            <Icon name="headphones" size={18} />
            <span>{t('rdListen')}</span>
          </button>
          {story.lang === 'zh' && (tab === 'convert' || tab === 'raw') && (
            <button onClick={() => (window.getSelection()?.removeAllRanges(), setSel(null), setSheet('ner'))}>
              <Icon name="userSearch" size={18} />
              <span>{t('selNer')}</span>
            </button>
          )}
          {tab === 'edit' && (
            <button
              onClick={() => {
                const s = (window.getSelection()?.toString() || sel.text).trim();
                setFix({ from: s, to: s });
                window.getSelection()?.removeAllRanges();
                setSel(null);
              }}
            >
              <Icon name="pen" size={18} />
              <span>{t('selFix')}</span>
            </button>
          )}
          {(tab === 'edit' || tab === 'tr') && (
            <button onClick={() => openReport(window.getSelection()?.toString() || sel.text)}>
              <Icon name="flag" size={18} />
              <span>{t('selReport')}</span>
            </button>
          )}
          <button class="danger" onClick={() => void removeJunk(sel)}>
            <Icon name="eraser" size={18} />
            <span>{t('selJunk')}</span>
          </button>
        </div>
      )}
      {sheet === 'word' && word && (
        <WordSheet
          story={story}
          src={word.src}
          initial={word.meaning}
          kind={word.kind}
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
    </div>
  );
}

/** Tab nguyên văn của truyện tiếng Trung luôn hiện chữ giản thể (nguồn phồn thể như twkan vẫn lưu nguyên trên máy). */
const rawView = (story: Story, lines: string[]) => (story.lang === 'zh' ? lines.map(toSimplified) : lines);

/** Nội dung một chương theo tab đang đọc (dùng cho TTS đọc tiếp, không cần giao diện). */
async function chapterLines(story: Story, c: Chapter, tab: Tab): Promise<string[]> {
  if (tab === 'tr') return (await getText(story.id, c.idx, trKind())) || (await getText(story.id, c.idx, 'edit')) || [];
  if (tab === 'raw') return rawView(story, [sourceHeading(story, c), ...(await ensureSource(story, c))]);
  if (tab === 'edit') {
    const e = await getText(story.id, c.idx, 'edit');
    if (e && e.length) return applyLocalFix(e);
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

function ConfigSheet({ onClose, ttsLang, pane: initial = 'display' }: { onClose: () => void; ttsLang: string; pane?: CfgPane }) {
  const s = settings.value;
  const [pane, setPane] = useState<CfgPane>(initial);
  const [custom, setCustom] = useState(s.sleepCustom ? String(s.sleepCustom) : '');
  const setCustomSleep = () => {
    const m = Math.round(Number(custom));
    if (!(m >= 1 && m <= 1440)) return toast(t('sleepCustomBad'));
    tts.setSleep(m);
    patchSettings({ sleepCustom: m });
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
      <div style={{ marginBottom: '16px' }}>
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
        <div class="stack" style={{ gap: '18px' }}>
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
            <label>{t('theme')}</label>
            <Seg
              value={s.theme === 'dark' && isPremium() ? 'dark' : 'light'}
              onChange={setTheme}
              options={[
                { v: 'light', label: themeLabel('light') },
                { v: 'dark', label: themeLabel('dark') },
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
        <div class="stack" style={{ gap: '18px' }}>
          <div class="field">
            <label>{t('ttsVoice')}</label>
            <Select
              title={t('ttsVoice')}
              value={s.ttsVoice}
              onChange={(v) => patchSettings({ ttsVoice: v })}
              options={[{ v: -1, label: t('ttsVoiceDefault') }, ...vlist.map((v) => ({ v: v.i, label: v.name, sub: v.lang }))]}
            />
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
        <div class="stack timer-pane">
          <div class={`timer-state ${timer !== null ? 'on' : ''}`}>
            <Icon name="timer" size={18} />
            <span>{timer === 'chapter' ? t('sleepFinishing') : typeof timer === 'number' ? t('sleepLeft', { m: left }) : t('sleepOff')}</span>
          </div>
          <div class="chips">
            {SLEEP_OPTS.map((m) => (
              <button key={m} class={`chip-btn ${typeof timer === 'number' && left > 0 && Math.abs(left - m) < 1 ? 'on' : ''}`} onClick={() => tts.setSleep(m)}>
                {t('minutes', { m })}
              </button>
            ))}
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
          <span class="tiny faint">{t('sleepHint')}</span>
          {timer !== null && (
            <button class="btn btn-danger-solid" onClick={() => tts.setSleep(null)}>
              <Icon name="close" size={16} stroke={2.4} /> {t('sleepCancel')}
            </button>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** Đoạn nguyên văn ứng với vùng [start, end) của dòng convert: token phủ vùng chọn + phần chữ giữ nguyên ở giữa các token. */
function srcSpan(r: LineResult, start: number, end: number): string {
  const toSrc = (pos: number, isEnd: boolean) => {
    let prev: Token | null = null;
    for (const tk of r.tokens) {
      if (pos >= tk.os && pos < tk.oe) return isEnd ? tk.se : tk.ss;
      if (isEnd && pos === tk.oe) return tk.se;
      if (tk.os >= pos) {
        const base = prev ? prev.se + (pos - prev.oe) : tk.ss - (tk.os - pos);
        return Math.max(prev ? prev.se : 0, Math.min(tk.ss, base));
      }
      prev = tk;
    }
    return prev ? Math.min(r.src.length, prev.se + (pos - prev.oe)) : pos;
  };
  const a = toSrc(start, false);
  const b = toSrc(end, true);
  return (b > a ? r.src.slice(a, b) : r.src).trim();
}

function WordSheet({ story, src, initial, kind, onClose, onSaved }: { story: Story; src: string; initial: string; kind?: Kind; onClose: () => void; onSaved: () => void }) {
  const [meaning, setMeaning] = useState(initial);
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
  const saveVp = async () => {
    await dictStore.setUser('vp', src, meaning.trim());
    onSaved();
  };
  const kindKey = kind ? (`kind_${kind}` as Key) : null;
  return (
    <Sheet onClose={onClose} title={t('wordTitle')}>
      <div class="stack">
        <dl class="kv">
          <dt>{t('wordSource')}</dt>
          <dd style={{ fontSize: '20px' }} lang="zh">
            {src}
          </dd>
          {kindKey && (
            <>
              <dt>{t('wordFrom')}</dt>
              <dd>
                <span class="badge">{t(kindKey)}</span>
              </dd>
            </>
          )}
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
          <TextInput class="input" value={meaning} onInput={(e) => setMeaning((e.target as HTMLInputElement).value)} />
        </div>
        <div class="word-save">
          <button class="btn btn-primary" onClick={saveStory} disabled={!meaning.trim()}>
            <Icon name="userSearch" size={18} />
            <span>
              <b>{t('wordSaveNames')}</b>
              <small>{t('wordSaveNamesSub')}</small>
            </span>
          </button>
          <button class="btn btn-ghost" onClick={saveVp} disabled={!meaning.trim()}>
            <Icon name="book" size={18} />
            <span>
              <b>{t('wordSaveVp')}</b>
              <small>{t('wordSaveVpSub')}</small>
            </span>
          </button>
        </div>
      </div>
    </Sheet>
  );
}

