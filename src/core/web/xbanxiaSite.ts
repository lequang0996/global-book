/**
 * 半夏小說 xbanxia.com (chuyển sang www.xbanxia.cc; phồn thể, UTF-8, HTTP thường).
 *   Thể loại : /list/{1..12}_{trang}.html       Danh sách: li.pop-book2 (a[title], img data-original, .pop-intro tác giả)
 *   Tìm kiếm : POST /modules/article/search_t.php (searchkey) -> li.pop-book2
 *   Truyện   : /books/{id}.html (.book-describe: h1, 作者︰, 類型︰, 狀態︰, 最近更新︰, .describe-html; mục lục đầy đủ .book-list li a)
 *   Chương   : /books/{id}/{cid}.html (#nr1, đoạn ngăn bằng <br>)
 */
import type { BookInfo, TocItem } from '../sto9';
import { chapterLines } from '../sto9';
import { absUrl, blockText, clean, elementDoc, hasNextPage, imgSrc } from './jieqi';
import { fetchDoc } from './fetchDoc';
import type { SiteAdapter, SiteItem } from './sites';

const BASE = 'https://www.xbanxia.cc';
const HOST_RE = /^https?:\/\/(?:www\.|m\.)?xbanxia\.(?:com|cc)/i;
const BOOK_RE = /\/books\/(\d+)(?:\.html|\/)/;
const AD_LINE = /半夏小說|半夏小说|xbanxia/i;
const GENRES = ['耽美同人', '男頻熱文', '現代情感', '古裝迷情', '穿越重生', '其他言情', '臺灣言情', '網游科幻', '恐怖推理', '仙俠言情', '玄幻言情', 'BG同人'];

const bookUrl = (id: string) => `${BASE}/books/${id}.html`;
const idOf = (url: string) => BOOK_RE.exec(url)?.[1] || null;
const coverFromId = (id: string) => `https://image.xbanxia.cc/files/article/image/${Math.floor(parseInt(id, 10) / 1000)}/${id}/${id}s.jpg`;

function list(doc: Document): SiteItem[] {
  const out: SiteItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('li.pop-book2, li.pop-book').forEach((li) => {
    const a = li.querySelector('a[href*="/books/"]');
    const id = idOf(a?.getAttribute('href') || '');
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({
      name: clean(a?.getAttribute('title') || li.querySelector('.pop-tit')?.textContent),
      link: bookUrl(id),
      cover: imgSrc(li.querySelector('img'), BASE) || coverFromId(id),
      author: clean(li.querySelector('.pop-intro')?.textContent) || undefined,
    });
  });
  return out;
}

const field = (doc: Document, label: RegExp) => {
  const p = [...doc.querySelectorAll('.book-describe p')].find((x) => label.test(clean(x.textContent)));
  return clean(p?.textContent).replace(label, '').replace(/^[︰：:]\s*/, '');
};

async function bookDoc(url: string) {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const { doc } = await fetchDoc(bookUrl(id));
  if (!doc.querySelector('.book-describe h1')) throw new Error('NO_INFO');
  return { id, doc };
}

function intro(doc: Document): string {
  const box = doc.querySelector('.describe-html')?.cloneNode(true) as Element | undefined;
  box?.querySelectorAll('[id^="bn-"], span, a').forEach((e) => e.remove()); // quảng cáo + dòng "如有惡意廣告…"
  return blockText(box);
}

function info(doc: Document, id: string) {
  return {
    name: clean(doc.querySelector('.book-describe h1')?.textContent),
    url: bookUrl(id),
    author: field(doc, /^作者/),
    cover: imgSrc(doc.querySelector('.book-img img'), BASE) || coverFromId(id),
    intro: intro(doc),
    category: field(doc, /^類型/),
    status: field(doc, /^狀態/),
    updated: field(doc, /^最近更新/),
  };
}

function tocOf(doc: Document, id: string): TocItem[] {
  const chapRe = new RegExp(`/books/${id}/\\d+\\.html`);
  const items: TocItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('li a[href]').forEach((a) => {
    const href = absUrl(a.getAttribute('href') || '', BASE);
    if (!chapRe.test(href) || seen.has(href)) return;
    seen.add(href);
    items.push({ title: clean(a.getAttribute('title') || a.textContent), url: href });
  });
  return items;
}

export const xbanxiaSite: SiteAdapter = {
  id: 'xbanxia',
  label: 'xbanxia',
  match: (url) => HOST_RE.test(url),
  async tabs() {
    return [];
  },
  async genres() {
    return GENRES.map((g, i) => ({ title: g, input: `/list/${i + 1}_1.html` }));
  },
  async list(input, page) {
    const { doc } = await fetchDoc(new URL(input.replace(/_\d+\.html$/, `_${page}.html`), BASE).toString());
    return { items: list(doc), next: hasNextPage(doc, page, /\/list\/\d+_(\d+)\.html/) ? String(page + 1) : '' };
  },
  async search(query, page) {
    const q = query.trim();
    if (!q || page > 1) return { items: [], next: '' };
    const { doc } = await fetchDoc(`${BASE}/modules/article/search_t.php`, { form: { searchkey: encodeURIComponent(q), Submit: '' } });
    return { items: list(doc), next: '' };
  },
  async detail(url) {
    const { id, doc } = await bookDoc(url);
    return { ...info(doc, id), chapters: tocOf(doc, id).length };
  },
  bookId: (url) => (HOST_RE.test(url.trim()) ? idOf(url) : null),
  async book(url): Promise<BookInfo> {
    const { id, doc } = await bookDoc(url);
    const d = info(doc, id);
    const items = tocOf(doc, id);
    if (!items.length) throw new Error('NO_TOC');
    return { id, url: d.url, title: d.name, author: d.author, cover: d.cover, intro: d.intro, toc: items };
  },
  async toc(url) {
    const { id, doc } = await bookDoc(url);
    return tocOf(doc, id);
  },
  async intro(url) {
    return intro((await bookDoc(url)).doc);
  },
  async chapter(url, title, strip) {
    const { doc } = await fetchDoc(url);
    const box = doc.querySelector('#nr1');
    if (!box) throw new Error('NO_CHAPTER');
    // chữ chương là text + <br> trực tiếp trong #nr1; các khối div/nav sau đó là báo lỗi, chương sau, đề cử, bình luận
    return chapterLines(elementDoc(box, 'div,nav,form'), title, (l) => AD_LINE.test(l) || strip(l));
  },
};
