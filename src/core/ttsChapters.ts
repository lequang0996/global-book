/**
 * Nội dung chương cho giọng đọc (không cần giao diện): trình đọc dùng khi nghe, và lúc app dựng lại giao diện mà phần Android
 * vẫn đang đọc (HyperOS giết tiến trình vẽ của WebView khi tắt màn hình, `MainActivity.rebuildUi`) thì JS nối lại phiên nghe
 * (`reattachTts`) để nạp tiếp các chương kế.
 */
import { getStory, getText, listChapters, type Chapter, type Story } from './db';
import { convertChapter, ensureSource, sourceHeading } from './library';
import { trKind, readingLang } from './settings';
import { applyLocalFix } from './config';
import { dictReady } from './resources';
import { toSimplified } from './qt/engine';
import { isNative, sleep } from './platform';
import * as tts from './tts';

export type ReadTab = 'raw' | 'convert' | 'edit' | 'tr';

/** Tab nguyên văn của truyện tiếng Trung luôn hiện chữ giản thể (nguồn phồn thể như twkan vẫn lưu nguyên trên máy). */
export const rawView = (story: Story, lines: string[]) => (story.lang === 'zh' ? lines.map(toSimplified) : lines);

/** chờ từ điển QT nạp xong (mở app lại khi đang nghe): tối đa ms */
async function dictWait(ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!dictReady.value && Date.now() < end) await sleep(500);
  return dictReady.value;
}

/** Nội dung một chương theo tab đang đọc. */
export async function chapterLines(story: Story, c: Chapter, tab: ReadTab, waitDict = false): Promise<string[]> {
  if (tab === 'tr') return (await getText(story.id, c.idx, trKind())) || (await getText(story.id, c.idx, 'edit')) || [];
  if (tab === 'raw') return rawView(story, [sourceHeading(story, c), ...(await ensureSource(story, c))]);
  if (tab === 'edit') {
    const e = await getText(story.id, c.idx, 'edit');
    if (e && e.length) return applyLocalFix(e);
  }
  if (story.lang === 'zh' && !dictReady.value && !(waitDict && (await dictWait(60_000)))) return [];
  return (await convertChapter(story, c)).map((r) => r.text);
}

/** Chương cách chương `from` d chương (1 = chương sau), dạng cho TTS; tab Biên tập mà chương chưa biên tập thì đọc bản convert. */
export async function ttsChapterFor(story: Story, chs: Chapter[], from: number, d: number, tab: ReadTab, title: (c: Chapter) => string, waitDict = false): Promise<tts.TtsChapter | null> {
  const pos = chs.findIndex((c) => c.idx === from);
  const c = chs[pos + d];
  if (!c) return null;
  const tb: ReadTab = tab === 'edit' && !(await getText(story.id, c.idx, 'edit'))?.length ? 'convert' : tab;
  const ls = await chapterLines(story, c, tb, waitDict);
  if (!ls.length) return null;
  return { key: `${story.id}|${c.idx}|${tb}`, lines: ls, title: title(c) };
}

/**
 * Mở app (hoặc giao diện vừa được dựng lại) mà phần Android vẫn đang đọc: nối lại phiên nghe — tô sáng, nhớ chỗ, nạp tiếp chương kế.
 * Không có trình đọc đang mở nên lấy chương kế thẳng từ IndexedDB.
 */
export async function reattachTts(): Promise<void> {
  if (!isNative) return;
  const st = await tts.ReaderAudio.state().catch(() => null);
  if (!st?.active || !st.key) return;
  const [sid, sidx, stab] = st.key.split('|');
  const story = await getStory(sid);
  if (!story) return;
  const chs = await listChapters(story.id);
  const tab = (stab || 'convert') as ReadTab;
  const title = (c: Chapter) => (story.lang === 'zh' ? c.viTitle || c.title : c.title) || story.name;
  const cur = chs.find((c) => c.idx === Number(sidx));
  const lines = cur ? await chapterLines(story, cur, tab, true).catch(() => [] as string[]) : [];
  const keyIdx = () => Number((tts.ttsSeg.value?.key || st.key).split('|')[1]);
  tts.attach(st, lines, tab === 'tr' ? readingLang() : 'vi', {
    title: cur ? title(cur) : story.name,
    next: (k?: string) => ttsChapterFor(story, chs, k ? Number(k.split('|')[1]) : keyIdx(), 1, tab, title, true),
    prev: () => ttsChapterFor(story, chs, keyIdx(), -1, tab, title, true),
  });
}
