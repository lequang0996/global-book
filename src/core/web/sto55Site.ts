/**
 * 思兔閱讀 sto55.com (phồn thể; mẫu trang khác sto9). Trang trả 403 cho yêu cầu không phải trình duyệt (Cloudflare)
 * nên đọc qua WebView thật như ixdzs/twkan; app không lách lớp kiểm tra, trang đòi xác minh thì người dùng tự xác minh.
 *   Xếp hạng : /top/{allvisit|monthvisit|weekvisit|allvote|goodnum|postdate|lastupdate}_{trang}.html, toàn bộ: /full_{trang}.html
 *   Thể loại : /class_{1..9}_{trang}.html          Danh sách: div.bookinfo (.bookname a, .author, .cat a)
 *   Tìm kiếm : /search/{từ khoá}/{trang}.html (form POST /search chuyển tới đây)
 *   Truyện   : /book/{id}/ (h1.booktitle, .booktag, p.bookintro)   Mục lục đủ: /book/{id}/ajax_index.html (<dd><a>)
 *   Chương   : /book/{id}/{cid}.html (div.readcotent, đoạn ngăn bằng <br>)
 */
import type { BookInfo, TocItem } from '../sto9';
import { chapterLines } from '../sto9';
import { absUrl, blockText, clean, elementDoc, hasNextPage } from './jieqi';
import { loadPage } from './webpage';
import type { SiteAdapter, SiteItem, SiteTab } from './sites';

const BASE = 'https://sto55.com';
const HOST_RE = /^https?:\/\/(?:www\.|m\.)?sto55\.com/i;
const BOOK_RE = /\/book\/(\d+)(?:\/|$)/;
const READY_PAGE = '.footer';
const READY_BOOK = 'h1.booktitle';
const READY_CHAPTER = '.readcotent';
// quảng cáo tên trang chèn giữa chương, có khi nằm chung dòng với chữ truyện: bỏ cụm đó, rồi bỏ dòng chỉ còn tên trang
const AD_PHRASE = /(?:想知道後續發展，?請訪問|想知道后续发展，?请访问)?思維?\.?兔\.?[閱阅]\.?[讀读](?:為您提供最快的小說更新|为您提供最快的小说更新)?/g;
const AD_LINE = /^[\s。，.]*$|sto55/i;

const bookUrl = (id: string) => `${BASE}/book/${id}/`;
const idOf = (url: string) => BOOK_RE.exec(url)?.[1] || null;
const coverFromId = (id: string) => `${BASE}/files/article/image/${Math.floor(parseInt(id, 10) / 1000)}/${id}/${id}s.jpg`;

const RANKS: SiteTab[] = [
  { title: '總排行榜', input: '/top/allvisit_1.html' },
  { title: '月排行榜', input: '/top/monthvisit_1.html' },
  { title: '周排行榜', input: '/top/weekvisit_1.html' },
  { title: '總推薦榜', input: '/top/allvote_1.html' },
  { title: '總收藏榜', input: '/top/goodnum_1.html' },
  { title: '最近更新', input: '/top/lastupdate_1.html' },
  { title: '最新入庫', input: '/top/postdate_1.html' },
  { title: '全本小說', input: '/full_1.html' },
];
const GENRES = ['玄幻奇幻', '武俠仙俠', '現代都市', '歷史軍事', '科幻小說', '遊戲競技', '恐怖靈異', '言情小說', '其他類型'];

function list(doc: Document): SiteItem[] {
  const out: SiteItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('.bookinfo').forEach((box) => {
    const a = box.querySelector('.bookname a[href]');
    const id = idOf(a?.getAttribute('href') || '');
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({
      name: clean(a?.textContent),
      link: bookUrl(id),
      cover: coverFromId(id),
      author: clean(box.querySelector('.author')?.textContent).replace(/^作者[：:]\s*/, '') || undefined,
      latest: clean(box.querySelector('.cat a')?.textContent) || undefined,
    });
  });
  return out;
}

async function bookDoc(url: string) {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const { doc } = await loadPage(bookUrl(id), { ready: READY_BOOK });
  if (!doc.querySelector(READY_BOOK)) throw new Error('NO_INFO');
  return { id, doc };
}

function intro(doc: Document): string {
  return blockText(doc.querySelector('p.bookintro'));
}

function info(doc: Document, id: string) {
  const tags = [...doc.querySelectorAll('.booktag span')].map((s) => clean(s.textContent));
  return {
    name: clean(doc.querySelector(READY_BOOK)?.textContent),
    url: bookUrl(id),
    author: clean(doc.querySelector('.bookinfo a[href*="/author/"]')?.textContent),
    cover: absUrl(doc.querySelector('.bookcover img')?.getAttribute('src') || '', BASE) || coverFromId(id),
    intro: intro(doc),
    category: tags[0] || '',
    status: tags.find((s) => /連載|完[結本]|连载|完结/.test(s)) || '',
    updated: clean(doc.querySelector('.booktime')?.textContent).replace(/^更新時間[：:]\s*/, ''),
  };
}

async function toc(url: string): Promise<TocItem[]> {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const chapRe = new RegExp(`/book/${id}/\\d+\\.html`);
  // trang truyện chỉ hiện ~40 chương; "點擊顯示全部章節" mở trang mục lục đầy đủ này
  const { doc } = await loadPage(`${BASE}/book/${id}/ajax_index.html`, { ready: 'dd a' });
  const items: TocItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('dd a[href]').forEach((a) => {
    const href = absUrl(a.getAttribute('href') || '', BASE);
    if (!chapRe.test(href) || seen.has(href)) return;
    seen.add(href);
    items.push({ title: clean(a.textContent), url: href });
  });
  return items;
}

export const sto55Site: SiteAdapter = {
  id: 'sto55',
  label: 'sto55',
  match: (url) => HOST_RE.test(url),
  dlDelay: [2000, 4000],
  async tabs() {
    return RANKS;
  },
  async genres() {
    return GENRES.map((g, i) => ({ title: g, input: `/class_${i + 1}_1.html` }));
  },
  async list(input, page) {
    const url = new URL(input.replace(/_\d+\.html$/, `_${page}.html`), BASE).toString();
    const { doc } = await loadPage(url, { ready: READY_PAGE });
    return { items: list(doc), next: hasNextPage(doc, page, /_(\d+)\.html/) ? String(page + 1) : '' };
  },
  async search(query, page) {
    const q = query.trim();
    if (!q) return { items: [], next: '' };
    const { doc } = await loadPage(`${BASE}/search/${encodeURIComponent(q)}/${page}.html`, { ready: READY_PAGE });
    return { items: list(doc), next: hasNextPage(doc, page, /\/search\/[^/]+\/(\d+)\.html/) ? String(page + 1) : '' };
  },
  async detail(url) {
    const { id, doc } = await bookDoc(url);
    const chapters = await toc(url).then((x) => x.length).catch(() => 0);
    return { ...info(doc, id), chapters };
  },
  bookId: (url) => (HOST_RE.test(url.trim()) ? idOf(url) : null),
  async book(url): Promise<BookInfo> {
    const { id, doc } = await bookDoc(url);
    const d = info(doc, id);
    const items = await toc(url);
    if (!items.length) throw new Error('NO_TOC');
    return { id, url: d.url, title: d.name, author: d.author, cover: d.cover, intro: d.intro, toc: items };
  },
  toc,
  async intro(url) {
    return intro((await bookDoc(url)).doc);
  },
  async chapter(url, title, strip, interactive) {
    const { doc } = await loadPage(url, { ready: READY_CHAPTER, interactive: !!interactive });
    const box = doc.querySelector(READY_CHAPTER);
    if (!box) throw new Error('NO_CHAPTER');
    const walker = doc.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent) n.textContent = n.textContent.replace(AD_PHRASE, '');
    return chapterLines(elementDoc(box), title, (l) => AD_LINE.test(l) || strip(l));
  },
};
