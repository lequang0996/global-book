/** Thư viện truyện: nhập TXT/EPUB/link truyện online (sto9, 69shuba…), tải chương, convert, xuất TXT. */
import { signal } from '@preact/signals';
import {
  getText, listChapters, listStories, putChapters, putStory, putText, getStory, kvGet, kvSet, byRecent, type Chapter, type Story, type Lang,
} from './db';
import { appConfig } from './config';
import { ChapterSplitter, decodeText, detectLanguage, chapterNumberInt, formatHeading, normalizeHeading, parseHeading, cleanLines, dropRepeatHeading, stripVolume, LEAD_NUM, halfDigits, isNoticeTitle, isSideTitle, cleanTocTitle } from './text';
import { parseEpub } from './epub';
import { siteFor, webBookKey, stripFilter } from './web/site';
import { settings } from './settings';
import { markBackground } from './web/webpage';
import { JunkCleaner } from './postprocess';
import { t } from '../i18n';
import { engine, toSimplified, type LineResult } from './qt/engine';
import { dictStore } from './qt/dict';
import { uid, isNative } from './platform';

export const stories = signal<Story[]>([]);
export async function refreshStories() {
  stories.value = await listStories();
}

/** Số chương đã biên tập đếm thật từ danh sách chương (`editedCount` cũ chỉ cộng dồn, không giảm khi bản biên tập bị xoá). */
export async function recountEdited(storyId: string): Promise<number> {
  return (await listChapters(storyId)).filter((c) => c.edited).length;
}

/** Sửa `editedCount` của mọi truyện MỘT lần (kv `edcount2`): bản cũ đếm sai (thư viện hiện "Đã biên tập 1294" khi không còn chương nào). */
export async function fixEditedCounts() {
  if (await kvGet<boolean>('edcount2', false)) return;
  let changed = false;
  for (const s of await listStories()) {
    const n = await recountEdited(s.id);
    if (n === (s.editedCount || 0)) continue;
    const cur = await getStory(s.id);
    if (!cur) continue;
    cur.editedCount = n; // không đổi updatedAt / readAt: thứ tự thư viện giữ nguyên
    await putStory(cur);
    changed = true;
  }
  await kvSet('edcount2', true);
  if (changed) await refreshStories();
}

const junk = () => new JunkCleaner(appConfig.value);

function newStory(p: Partial<Story> & Pick<Story, 'name' | 'lang' | 'kind'>): Story {
  const now = Date.now();
  return {
    id: uid('s'),
    viName: p.lang === 'vi' ? p.name : '',
    url: '',
    author: '',
    cover: '',
    createdAt: now,
    updatedAt: now,
    readAt: now,
    lastChapter: 0,
    lastScroll: 0,
    chapterCount: 0,
    editedCount: 0,
    ...p,
  };
}

/**
 * Tiêu đề trong mục lục trang nguồn: mẫu chương của cấu hình (第X章…, kể cả có tiền tố quyển "第一卷 第3章"), không khớp thì
 * số Ả Rập đứng đầu + dấu ngăn ("1.齊彧", "12、聚首", "3 - 標題"): mỗi mục của mục lục là một chương nên số đứng đầu là số chương.
 * Chương phụ (序章, 楔子, 番外…) không có số: giữ nguyên tên.
 */
const NO_ZHANG = /^第\s*([0-9０-９]{1,5})\s*[\s.．、:：]\s*(.+)$/; // "第354 没什么不可能" (thiếu chữ 章)
export function tocHeading(splitter: ChapterSplitter, title: string): [string, string] | null {
  let h: [string, string] | null = splitter.matchHeading(title);
  if (!h) {
    const s = stripVolume(title || '');
    const m = LEAD_NUM.exec(s) || NO_ZHANG.exec(s);
    if (m) h = [halfDigits(m[1]), m[2].trim()];
  }
  if (!h) return null;
  return [h[0], dropLeadNum(h[1], h[0])];
}
/** Tên chương lặp lại số ("第161章 161.一碟一碟"): bỏ số lặp. */
function dropLeadNum(title: string, num: string): string {
  const m = LEAD_NUM.exec(title);
  return m && chapterNumberInt(halfDigits(m[1])) === chapterNumberInt(num) ? m[2].trim() : title;
}

/**
 * Mục lục trang nguồn có chương không ghi số (tác giả bỏ đánh số giữa chừng, cả truyện chỉ có tên, hoặc bản cũ lưu tên không kèm số):
 * mỗi mục của mục lục là một chương. Khoảng trống giữa hai chương có số khớp đúng vị trí (hoặc đoạn đầu mà chương có số đầu tiên
 * mang đúng số thứ tự) thì đánh theo vị trí; còn lại = số của chương trước + 1 (cả truyện không có số thì từ 1), trừ chương thông báo
 * (cảm tạ, xin nghỉ…) và chương phụ (序章, 楔子, 番外…). `prev`: các chương đã có trước đó (thêm chương mới vào cuối).
 * Trả về các chương đã đổi.
 */
export function numberToc(chs: Chapter[], prev: Chapter[] = []): Chapter[] {
  const all = [...prev, ...chs];
  const mine = new Set(chs);
  const out = new Set<Chapter>();
  for (const c of chs) {
    const ct = cleanTocTitle(c.title); // bỏ ghi chú của tác giả cuối tên ("（4.1K字-求訂閱）")
    if (ct !== c.title) {
      c.title = ct;
      c.viTitle = '';
      out.add(c);
    }
  }
  const set = (c: Chapter, n: number) => {
    if (!mine.has(c) || c.number) return;
    c.number = String(n);
    out.add(c);
  };
  // 1) khoảng trống khớp đúng vị trí: chương có số a ở vị trí i, b ở vị trí j, b - a = j - i -> các chương giữa là a+1…b-1
  //    (đoạn đầu: chương đầu tiên có số b ở vị trí j, b = j + 1 -> các chương trước là 1…j). Khớp thì đánh cả chương tên giống thông báo.
  let pi = -1;
  let pa = 0;
  all.forEach((c, j) => {
    const b = chapterNumberInt(c.number);
    if (b === null) return;
    if (j - pi > 1 && b - pa === j - pi) for (let k = pi + 1; k < j; k++) set(all[k], pa + (k - pi));
    else if (j - pi > 1) {
      // lệch vì có thông báo / chương phụ xen giữa ("月末，求一下月票！"): bỏ chúng ra, khớp ĐÚNG số chương thì đánh
      // (không khớp thì không đoán: tên chương thật cũng có thể giống thông báo, vd. "請假了")
      const body: Chapter[] = [];
      for (let k = pi + 1; k < j; k++) if (!all[k].number && !isNoticeTitle(all[k].title) && !isSideTitle(all[k].title)) body.push(all[k]);
      if (body.length && body.length === b - pa - 1) body.forEach((c, k) => set(c, pa + 1 + k));
    }
    pi = j;
    pa = b;
  });
  // 2) còn lại: số của chương trước + 1 (cả truyện không có số thì từ 1), trừ thông báo / chương phụ
  const anyNum = all.some((c) => chapterNumberInt(c.number) !== null);
  let last: number | null = anyNum ? null : 0;
  for (const c of all) {
    const n = chapterNumberInt(c.number);
    if (n !== null) {
      last = n;
      continue;
    }
    if (c.number || last === null || !mine.has(c) || isNoticeTitle(c.title) || isSideTitle(c.title)) continue;
    last += 1;
    set(c, last);
  }
  return [...out];
}

/**
 * Truyện online lưu từ bản cũ: nhận lại số chương ("1.齊彧", "第354 …", số lặp trong tên, chương không ghi số đánh theo vị trí),
 * lưu trên máy. Chạy lại không đổi gì (chỉ sửa chương chưa có số / tên còn số lặp).
 */
export async function repairNumbers(story: Story, chs: Chapter[], fromToc = false): Promise<Chapter[]> {
  if (story.kind !== 'web') return [];
  const fixed = new Set<Chapter>();
  // bản cũ lưu tên chương mà mất số ("不怪她" thay vì "第1章 不怪她"): đọc lại mục lục trang nguồn MỘT lần và lấy số theo link chương
  // (mục lục là chuẩn: sửa cả số đã đoán sai theo vị trí). Chỉ khi người dùng mở trang truyện (fromToc), không chạy ở việc nền.
  // còn chương không số (kể cả tên giống thông báo: "請假了" có thể là chương thật) -> số các chương khác cũng có thể đã bị đoán sai
  const lost = chs.some((c) => !c.number);
  const flag = `tocfix1:${story.id}`;
  if (fromToc && lost && !(await kvGet(flag, false))) {
    try {
      const site = siteFor(story.url);
      const toc = site && site.bookId(story.url) ? await site.toc(story.url) : [];
      const sp = new ChapterSplitter(appConfig.value.chapterPatterns);
      const byUrl = new Map<string, [string, string]>();
      for (const x of toc) {
        const h = tocHeading(sp, cleanTocTitle(x.title));
        if (h && h[0]) byUrl.set(x.url, [h[0], h[1]]);
      }
      for (const c of chs) {
        const h = c.url ? byUrl.get(c.url) : undefined;
        if (!h || (c.number === h[0] && c.title === h[1])) continue;
        c.number = h[0];
        c.title = h[1];
        c.viTitle = '';
        fixed.add(c);
      }
      if (toc.length) await kvSet(flag, true);
    } catch {
      /* không có mạng / trang đòi xác minh: lần mở sau thử lại */
    }
  }
  for (const c of chs) {
    if (c.viTitle?.includes('(*)')) {
      c.viTitle = ''; // tên dịch còn dấu ghi chú "(*)" của từ điển Names: dịch lại
      fixed.add(c);
    }
    if (c.number) {
      const t2 = dropLeadNum(c.title, c.number);
      if (t2 !== c.title) {
        c.title = t2;
        c.viTitle = '';
        fixed.add(c);
      }
      continue;
    }
    const s = stripVolume(c.title || '');
    const m = LEAD_NUM.exec(s) || NO_ZHANG.exec(s);
    const n = m ? chapterNumberInt(halfDigits(m[1])) : null;
    if (!m || n === null) continue;
    c.number = String(n);
    c.title = m[2].trim();
    c.viTitle = '';
    fixed.add(c);
  }
  for (const c of numberToc(chs)) fixed.add(c);
  if (fixed.size) await putChapters([...fixed]);
  // chương đã biên tập khi còn mất số: tiêu đề bản biên tập thành "Chương X: Tên" theo số vừa nhận
  for (const c of fixed) {
    if (!c.number || !c.edited) continue;
    const ed = await getText(story.id, c.idx, 'edit');
    if (!ed?.length) continue;
    const h = parseHeading(ed[0]);
    if (h && String(h.num) === String(chapterNumberInt(c.number) ?? c.number)) continue;
    await putText(story.id, c.idx, 'edit', [formatHeading(c.number, h ? h.title : ed[0]), ...ed.slice(1)]);
  }
  return [...fixed];
}

function chapterFrom(storyId: string, idx: number, num: string, title: string, url = '', hasSource = true): Chapter {
  const n = chapterNumberInt(num);
  return { storyId, idx, number: n !== null ? String(n) : num, title, viTitle: '', url, hasSource, edited: false, error: '' };
}

/** Tên tiếng Việt cho truyện/tiêu đề tiếng Trung (convert bằng từ điển nếu đã tải). */
async function viOf(text: string): Promise<string> {
  if (!text || !(await dictStore.ready())) return '';
  try {
    return (await engine.translateText(text)).replace(/^"|"$/g, '');
  } catch {
    return '';
  }
}

/** Mô tả truyện: tải bổ sung (truyện online cũ) và convert sang tiếng Việt khi có từ điển. */
export async function ensureIntro(story: Story): Promise<Story> {
  let changed = false;
  if (story.intro === undefined && story.kind === 'web') {
    try {
      story.intro = (await siteFor(story.url)?.intro(story.url)) ?? '';
      changed = true;
    } catch {
      /* thử lại lần sau */
    }
  }
  if (story.lang === 'zh' && story.intro && !story.viIntro && (await dictStore.ready())) {
    try {
      const res = await engine.translateLines(story.intro.split(/\n+/));
      story.viIntro = res.map((r) => r.text).join('\n');
      changed = true;
    } catch {
      /* bỏ qua */
    }
  }
  if (story.lang === 'zh' && story.author && !story.viAuthor) {
    const vi = await viOf(story.author);
    if (vi) {
      story.viAuthor = vi;
      changed = true;
    }
  }
  if (changed) {
    const fresh = (await getStory(story.id)) || story;
    const s = { ...fresh, intro: story.intro, viIntro: story.viIntro, viAuthor: story.viAuthor };
    await putStory(s);
    stories.value = stories.value.map((x) => (x.id === s.id ? s : x));
    return s;
  }
  return story;
}

export async function fillViTitles(story: Story, chs: Chapter[]): Promise<void> {
  if (story.lang !== 'zh' || !(await dictStore.ready())) return;
  const need = chs.filter((c) => !c.viTitle && c.title);
  if (!need.length) return;
  for (let i = 0; i < need.length; i += 200) {
    const part = need.slice(i, i + 200);
    const res = await engine.translateLines(part.map((c) => c.title));
    part.forEach((c, j) => (c.viTitle = res[j].text));
  }
  await putChapters(need);
  if (!story.viName) {
    story.viName = await viOf(story.name);
    await putStory(story);
  }
}

// ---------------------------------------------------------------- nhập
export async function importText(fileName: string, buf: ArrayBuffer): Promise<Story> {
  const text = decodeText(buf);
  const lang: Lang = detectLanguage(text);
  const name = fileName.replace(/\.[^.]+$/, '').trim() || 'Untitled';
  const raw = new ChapterSplitter(appConfig.value.chapterPatterns).split(text, lang === 'zh' ? '全文' : 'Toàn văn');
  return saveImported(newStory({ name, lang, kind: 'file' }), raw.map((c) => ({ num: c.number, title: c.title, lines: c.lines })));
}

export async function importEpub(fileName: string, buf: ArrayBuffer): Promise<Story> {
  const book = parseEpub(new Uint8Array(buf));
  const sample = book.chapters.slice(0, 5).map((c) => c.lines.join('\n')).join('\n');
  const lang: Lang = detectLanguage(sample);
  const name = book.title || fileName.replace(/\.[^.]+$/, '');
  const splitter = new ChapterSplitter(appConfig.value.chapterPatterns);
  const items = book.chapters.map((c) => {
    const h = splitter.matchHeading(c.title);
    return { num: h ? h[0] : '', title: h ? h[1] : c.title, lines: c.lines };
  });
  return saveImported(newStory({ name, lang, kind: 'epub', author: book.author, cover: book.cover, intro: book.intro }), items);
}

async function saveImported(story: Story, items: { num: string; title: string; lines: string[] }[]): Promise<Story> {
  const cl = junk();
  const chs: Chapter[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    chs.push(chapterFrom(story.id, i, it.num, it.title));
    // truyện nhập từ máy: luôn chuẩn hoá đoạn (mỗi đoạn một dòng, bỏ dòng trống / chỉ có ký tự vô hình)
    await putText(story.id, i, 'src', cleanLines(cl.apply(cleanLines(it.lines))));
  }
  story.chapterCount = chs.length;
  if (story.lang === 'zh') story.viName = await viOf(story.name);
  await putChapters(chs);
  await putStory(story);
  await fillViTitles(story, chs);
  await refreshStories();
  return story;
}

/** Truyện online đã có trong thư viện (cùng trang, cùng id truyện). */
export function findWebStory(url: string): Story | undefined {
  const key = webBookKey(url);
  return key ? stories.value.find((s) => s.kind === 'web' && webBookKey(s.url) === key) : undefined;
}

export async function importUrl(url: string): Promise<Story> {
  const existing = findWebStory(url);
  if (existing) return existing;
  const site = siteFor(url);
  if (!site || !site.bookId(url)) throw new Error(t('unsupportedUrl'));
  const book = await site.book(url);
  const story = newStory({ name: book.title, lang: 'zh', kind: 'web', url: book.url, author: book.author, cover: book.cover, intro: book.intro });
  story.status = book.status || '';
  story.statusAt = Date.now();
  const splitter = new ChapterSplitter(appConfig.value.chapterPatterns);
  const chs = book.toc.map((t, i) => {
    const h = tocHeading(splitter, t.title);
    return chapterFrom(story.id, i, h ? h[0] : '', h ? h[1] : t.title, t.url, false);
  });
  numberToc(chs);
  story.chapterCount = chs.length;
  story.viName = await viOf(story.name);
  if (story.author) story.viAuthor = (await viOf(story.author)) || undefined;
  await putChapters(chs);
  await putStory(story);
  await fillViTitles(story, chs);
  await refreshStories();
  return story;
}

// ---------------------------------------------------------------- tình trạng truyện (bộ lọc thư viện)
/** Tình trạng của trang nguồn nghĩa là đã hoàn thành (full). */
export const isFullStatus = (s?: string) => !!s && /完结|完結|完本|全本|已完|完成|完毕|完畢|全文完|completed|finished|\bfull\b|hoàn thành|trọn bộ/i.test(s);
export type StoryGroup = 'ongoing' | 'full' | 'local';
/** Nhóm của truyện trong bộ lọc thư viện: nhập từ máy / đã full / đang ra (chưa rõ tình trạng thì coi là đang ra). */
export const storyGroup = (s: Story): StoryGroup => (s.kind !== 'web' ? 'local' : isFullStatus(s.status) ? 'full' : 'ongoing');

let filling = false;
/** Đọc tình trạng của truyện online chưa có (hoặc đang ra mà đọc đã quá 7 ngày), lần lượt từng truyện, chạy nền. */
export async function fillStatuses() {
  if (filling) return;
  filling = true;
  let changed = false;
  try {
    const week = 7 * 86400_000;
    const todo = stories.value.filter((s) => s.kind === 'web' && (s.status === undefined || (!isFullStatus(s.status) && Date.now() - (s.statusAt || 0) > week)));
    for (const s of todo) {
      const site = siteFor(s.url);
      if (!site?.status) continue;
      try {
        const st = await site.status(s.url);
        const cur = await getStory(s.id);
        if (!cur) continue;
        cur.status = st;
        cur.statusAt = Date.now();
        await putStory(cur);
        changed = true;
      } catch {
        /* lần sau */
      }
    }
  } finally {
    filling = false;
    if (changed) await refreshStories();
  }
}

/** Xoá rác (mẫu chung + mẫu riêng của máy) khỏi nguyên văn vừa tải. */
export const cleanRaw = (raw: string[]) => junk().apply(raw);

/**
 * Thêm các chương mới (mục lục do code Android tự kiểm tra, UpdateWorker) vào cuối truyện, bỏ chương đã có (theo link).
 * Trả về các chương vừa thêm.
 */
export async function addTocItems(story: Story, items: { u: string; t: string }[]): Promise<Chapter[]> {
  const chs = await listChapters(story.id);
  const known = new Set(chs.map((c) => c.url));
  const splitter = new ChapterSplitter(appConfig.value.chapterPatterns);
  const add: Chapter[] = [];
  let idx = chs.length;
  for (const it of items) {
    if (!it.u || known.has(it.u)) continue;
    known.add(it.u);
    const h = tocHeading(splitter, it.t);
    add.push(chapterFrom(story.id, idx++, h ? h[0] : '', h ? h[1] : it.t, it.u, false));
  }
  numberToc(add, chs);
  if (add.length) {
    await putChapters(add);
    story.chapterCount = chs.length + add.length;
    story.updatedAt = Date.now();
    await putStory(story);
    await fillViTitles(story, add);
    await refreshStories();
  }
  return add;
}

/** Kiểm tra chương mới (truyện đọc online). Trả về số chương mới thêm. */
export async function checkNewChapters(story: Story): Promise<number> {
  if (story.kind !== 'web') return 0;
  const site = siteFor(story.url);
  if (!site || !site.bookId(story.url)) return 0;
  const toc = await site.toc(story.url);
  const chs = await listChapters(story.id);
  const known = new Set(chs.map((c) => c.url));
  const splitter = new ChapterSplitter(appConfig.value.chapterPatterns);
  const add: Chapter[] = [];
  let idx = chs.length;
  for (const t of toc) {
    if (known.has(t.url)) continue;
    const h = tocHeading(splitter, t.title);
    add.push(chapterFrom(story.id, idx++, h ? h[0] : '', h ? h[1] : t.title, t.url, false));
  }
  numberToc(add, chs);
  if (add.length) {
    await putChapters(add);
    story.chapterCount = chs.length + add.length;
    story.updatedAt = Date.now();
    await putStory(story);
    await fillViTitles(story, add);
    await refreshStories();
  }
  return add.length;
}

// ---------------------------------------------------------------- nội dung chương
// Mặc định đọc online: chương mở ra chỉ giữ trong bộ nhớ tạm (không lưu vào máy). Chỉ khi người dùng TẢI chương
// (download.ts, save = true) nguyên văn mới được lưu -> đọc offline, xuất EPUB, phân tích tên cả truyện.
const ONLINE_MAX = 120;
const online = new Map<string, string[]>();
const okey = (storyId: string, idx: number) => `${storyId}|${idx}`;
function remember(k: string, lines: string[]) {
  online.delete(k);
  online.set(k, lines);
  while (online.size > ONLINE_MAX) online.delete(online.keys().next().value!);
}

/** Nguyên văn đang có (đã tải hoặc đang đọc online trong phiên) — không tải mạng. */
export async function sourceIfAvailable(story: Story, ch: Chapter): Promise<string[]> {
  const have = await getText(story.id, ch.idx, 'src');
  if (have && have.length) return have;
  return online.get(okey(story.id, ch.idx)) || [];
}

/** Cập nhật nguyên văn (vd. sau khi xoá rác): chương đã tải -> lưu máy, chương online -> bộ nhớ tạm. */
export async function setSource(story: Story, ch: Chapter, lines: string[]) {
  if (ch.hasSource || (await getText(story.id, ch.idx, 'src'))?.length) await putText(story.id, ch.idx, 'src', lines);
  else remember(okey(story.id, ch.idx), lines);
}

const fetching = new Map<string, Promise<string[]>>();

async function fetchSource(story: Story, ch: Chapter, interactive: boolean): Promise<string[]> {
  const cl = junk();
  const site = siteFor(story.url);
  if (!site) throw new Error(t('unsupportedUrl'));
  const raw = await site.chapter(ch.url!, ch.title, stripFilter(appConfig.value.stripLines), interactive);
  const lines = cl.apply(raw);
  // chương rỗng là lỗi (không giữ vào bộ nhớ tạm, không coi là đã tải) -> lần mở sau tải lại
  if (!lines.length) throw new Error(t('chapterEmpty'));
  return lines;
}

/** Lấy nguyên văn chương; chương online lấy về được lưu luôn trên máy (tải chương miễn phí), save=false chỉ giữ tạm. */
export async function ensureSource(story: Story, ch: Chapter, save = true, interactive = false, background = false): Promise<string[]> {
  let have = await getText(story.id, ch.idx, 'src');
  if (have && have.length) return have;
  if (story.kind !== 'web' || !ch.url) return have || [];
  if (isNative) {
    // chương có thể đã được hàng tải của code Android tải xong mà chưa nhận vào thư viện
    await (await import('./download')).ingestStaged();
    have = await getText(story.id, ch.idx, 'src');
    if (have && have.length) return have;
  }
  const k = okey(story.id, ch.idx);
  let lines = online.get(k);
  if (!lines) {
    // trình đọc và phân tích tên cùng xin một chương: dùng chung một lượt tải (trang WebView tải lần lượt từng trang một)
    const fk = `${k}|${interactive ? 1 : 0}`;
    let p = fetching.get(fk);
    if (!p) {
      const url = ch.url;
      if (background) markBackground(url, true);
      p = fetchSource(story, ch, interactive).finally(() => {
        fetching.delete(fk);
        if (background) markBackground(url, false);
      });
      fetching.set(fk, p);
    }
    lines = await p;
    if (await getText(story.id, ch.idx, 'src').then((x) => x?.length)) return lines; // lượt kia đã lưu
  }
  if (save && lines.length) {
    await putText(story.id, ch.idx, 'src', lines);
    ch.hasSource = true;
    await putChapters([ch]);
    online.delete(k);
  } else remember(k, lines);
  return lines;
}

/** Tiêu đề gốc của chương (dùng làm dòng đầu khi convert). */
export function sourceHeading(story: Story, ch: Chapter): string {
  if (story.lang === 'zh') {
    const n = chapterNumberInt(ch.number);
    return n !== null ? `第${n}章 ${ch.title}`.trim() : ch.title;
  }
  return formatHeading(ch.number, ch.title);
}

/** Convert một chương: dòng đầu là tiêu đề "Chương X: ..." đã chuẩn hoá. */
/** Sắp lại trật tự câu cho truyện: nút trên thanh trình đọc (theo truyện), chưa bấm thì theo Cài đặt. */
export const reorderOn = (story: Story) => story.reorder ?? settings.value.qtReorder !== false;

export async function convertChapter(story: Story, ch: Chapter): Promise<LineResult[]> {
  const body = dropRepeatHeading(junk().apply(await ensureSource(story, ch)), ch.number, ch.title);
  if (story.lang !== 'zh') {
    const head = formatHeading(ch.number, ch.title);
    return [head, ...body].map((t) => ({ src: t, text: t, tokens: [] }));
  }
  const names = await dictStore.storyNames(story.id);
  const res = await engine.translateLines([sourceHeading(story, ch), ...body], names, { reorder: reorderOn(story) });
  if (res.length) {
    const h = parseHeading(res[0].text);
    const viTitle = h ? h.title : res[0].text;
    res[0] = { ...res[0], text: normalizeHeading(res[0].text, ch.number), tokens: [] };
    if (!ch.viTitle && viTitle) {
      ch.viTitle = viTitle;
      await putChapters([ch]);
    }
  }
  return res;
}

/**
 * Convert nhiều chương đã có nguyên văn trong một lần gọi engine (xuất EPUB): mỗi lần gọi engine phải dựng bộ tra từ cho cả
 * lô, gộp 40 chương nhanh hơn ~2,5 lần so với từng chương (24 ms so với 62 ms/chương trên máy tính). Kết quả giống hệt
 * convertChapter (tiêu đề `Chương X: Tên`, xoá rác, sắp câu theo truyện).
 */
async function convertMany(story: Story, items: { ch: Chapter; src: string[] }[]): Promise<string[][]> {
  const jc = junk();
  const bodies = items.map((it) => dropRepeatHeading(jc.apply(it.src), it.ch.number, it.ch.title));
  if (story.lang !== 'zh') return items.map((it, k) => [formatHeading(it.ch.number, it.ch.title), ...bodies[k]]);
  const names = await dictStore.storyNames(story.id);
  const all: string[] = [];
  items.forEach((it, k) => all.push(sourceHeading(story, it.ch), ...bodies[k]));
  const res = await engine.translateLines(all, names, { reorder: reorderOn(story) });
  const out: string[][] = [];
  const titled: Chapter[] = [];
  let at = 0;
  items.forEach((it, k) => {
    const part = res.slice(at, at + 1 + bodies[k].length).map((r) => r.text);
    at += 1 + bodies[k].length;
    const h = parseHeading(part[0]);
    const viTitle = h ? h.title : part[0];
    part[0] = normalizeHeading(part[0], it.ch.number);
    if (!it.ch.viTitle && viTitle) titled.push(Object.assign(it.ch, { viTitle }));
    out.push(part);
  });
  if (titled.length) await putChapters(titled);
  return out;
}

export async function touchStory(story: Story, patch: Partial<Story>) {
  const s = await getStory(story.id);
  // truyện đã bị xoá trong lúc việc nền (biên tập, tải) còn chạy: không ghi lại, nếu không truyện "sống lại" trong thư viện
  if (!s) return Object.assign({ ...story }, patch);
  Object.assign(s, patch, { updatedAt: Date.now() });
  await putStory(s);
  stories.value = stories.value.map((x) => (x.id === s.id ? s : x)).sort(byRecent);
  return s;
}

/** Lấy nội dung để xuất: mode 'edit' (bản biên tập; chương chưa biên tập dùng convert nếu fillConvert) hoặc 'convert'. */
export async function collectExport(
  story: Story,
  mode: 'edit' | 'convert',
  fillConvert: boolean,
  onProgress?: (d: number, t: number) => void,
): Promise<{ title: string; lines: string[] }[]> {
  const chs = await listChapters(story.id);
  // giữ đúng thứ tự chương; chương cần convert gom thành lô (convertMany) rồi điền vào chỗ của nó
  const slots: (string[] | null)[] = [];
  let batch: { ch: Chapter; src: string[]; at: number }[] = [];
  const flush = async () => {
    if (!batch.length) return;
    const b = batch;
    batch = [];
    try {
      const res = await convertMany(story, b);
      b.forEach((it, k) => (slots[it.at] = res[k]));
    } catch {
      /* lô lỗi: bỏ qua các chương đó */
    }
  };
  for (let i = 0; i < chs.length; i++) {
    const ch = chs[i];
    if (i % 10 === 0) onProgress?.(i, chs.length);
    slots.push(null);
    if (mode === 'edit') slots[i] = await getText(story.id, ch.idx, 'edit');
    if (slots[i]) continue;
    // chỉ dùng chương đã tải nguyên văn: không tự tải thêm chương
    if (mode === 'convert' || fillConvert) {
      const src = await getText(story.id, ch.idx, 'src');
      if (src?.length) batch.push({ ch, src, at: i });
      if (batch.length >= 40) await flush();
    }
  }
  await flush();
  onProgress?.(chs.length, chs.length);
  const out: { title: string; lines: string[] }[] = [];
  slots.forEach((lines, i) => lines?.length && out.push({ title: lines[0] || chs[i].viTitle || chs[i].title, lines }));
  return out;
}

export { toSimplified };
