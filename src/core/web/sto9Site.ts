/**
 * Lấy dữ liệu duyệt truyện từ sto9.com (theo cách plugin vBook sto9 làm): bảng xếp hạng/thể loại, tìm kiếm, chi tiết.
 * Truyện trong thư viện: thông tin, mục lục, chương lấy bằng sto9.ts.
 */
import { bookIdFromUrl, fetchBook, fetchChapter, fetchIntro, fetchToc, STO9_HOST_RE } from '../sto9';
import { absUrl, clean, hasNextArrow, imgSrc, introText, itemsOf, meta } from './jieqi';
import { fetchDoc } from './fetchDoc';
import { makeSite } from './makeSite';
import type { SiteItem, SiteTab } from './sites';

const BASE = 'https://sto9.com';
const bookUrl = (id: string) => `${BASE}/book/${id}.html`;
/** Ảnh bìa suy ra từ id: /files/article/image/{id/1000}/{id}/{id}s.jpg */
const coverFromId = (id: string) => `${BASE}/files/article/image/${Math.floor(parseInt(id, 10) / 1000)}/${id}/${id}s.jpg`;
const getDoc = async (url: string) => (await fetchDoc(url)).doc;

/**
 * Trang danh sách không có class ổn định: đọc các thẻ <a> theo thứ tự (link truyện -> link tác giả -> chương mới nhất).
 * Mục thật luôn có link /author/ riêng; khối "đề cử" bên cạnh thì không.
 */
function parseBookList(doc: Document, requireAuthor: boolean): SiteItem[] {
  const map = new Map<string, { name: string; cover: string; author: string; latest: string }>();
  let cur: { name: string; cover: string; author: string; latest: string } | null = null;
  doc.querySelectorAll('a').forEach((el) => {
    const href = el.getAttribute('href') || '';
    if (!href) return;
    const text = clean(el.textContent);
    const bm = /\/book\/(\d+)\.html/.exec(href);
    if (bm) {
      if (!map.has(bm[1])) map.set(bm[1], { name: '', cover: '', author: '', latest: '' });
      cur = map.get(bm[1])!;
      const img = el.querySelector('img');
      if (img && !cur.cover) cur.cover = imgSrc(img, BASE);
      if (text && !cur.name && text !== '點擊閱讀' && text !== '加入書架') {
        const half = text.split(' ');
        cur.name = half.length === 2 && half[0] === half[1] ? half[0] : text;
      }
      return;
    }
    if (!cur) return;
    if (href.includes('/author/')) {
      if (!cur.author && text) cur.author = text;
    } else if (/\/txt\/\d+\//.test(href) && !cur.latest && text) cur.latest = text;
  });
  const out: SiteItem[] = [];
  for (const [id, b] of map) {
    if (!b.name || (requireAuthor && !b.author)) continue;
    out.push({ name: b.name, link: bookUrl(id), cover: b.cover || coverFromId(id), author: b.author, latest: b.latest });
  }
  return out;
}

/** Trang kết quả tìm kiếm: mỗi truyện một <li> (tác giả là <label> đầu, không có link /author/). */
const parseSearchList = (doc: Document) =>
  itemsOf(doc.querySelectorAll('#article_list_content li, .newbox li'), (li) => {
    const a = li.querySelector('h3 a[href*="/book/"]') || li.querySelector('a[href*="/book/"]');
    const id = /\/book\/(\d+)\.html/.exec(a?.getAttribute('href') || '')?.[1];
    if (!id) return null;
    return {
      name: clean(li.querySelector('h3')?.textContent || a?.textContent),
      link: bookUrl(id),
      cover: imgSrc(li.querySelector('img'), BASE) || coverFromId(id),
      author: clean(li.querySelector('.labelbox label')?.textContent),
      latest: clean(li.querySelector('.zxzj a')?.textContent),
    };
  });

const RANKS: SiteTab[] = [
  { title: '人氣榜', input: '/novels/weekvisit_0_0_1.html' },
  { title: '推薦榜', input: '/novels/allvote_0_0_1.html' },
  { title: '新書榜', input: '/novels/newhot_0_0_1.html' },
  { title: '最近更新', input: '/novels/class/0_1.html' },
];
const GENRE_FALLBACK = ['全部分類', '玄幻奇幻', '武俠仙俠', '現代都市', '歷史軍事', '科幻小說', '遊戲競技', '恐怖靈異', '言情小說', '動漫同人', '其他類型'];

async function siteSearch(query: string): Promise<SiteItem[]> {
  const enc = encodeURIComponent(query);
  const attempts: { url: string; form?: Record<string, string> }[] = [
    { url: `${BASE}/modules/article/search.php?searchkey=${enc}&searchtype=articlename` },
    { url: `${BASE}/modules/article/search.php`, form: { searchkey: enc, searchtype: 'articlename' } },
    { url: `${BASE}/modules/article/search.php`, form: { searchkey: enc, searchtype: 'author' } },
    { url: `${BASE}/search.php?searchkey=${enc}` },
    { url: `${BASE}/search?q=${enc}` },
    { url: `${BASE}/search/${enc}.html` },
  ];
  for (const a of attempts) {
    let r;
    try {
      r = await fetchDoc(a.url, { form: a.form });
    } catch {
      continue;
    }
    // khớp đúng tên có thể chuyển thẳng tới trang truyện
    const m = /\/book\/(\d+)\.html/.exec(r.url || '');
    if (m) {
      const name = meta(r.doc, 'og:novel:book_name') || meta(r.doc, 'og:title');
      if (name) return [{ name, link: bookUrl(m[1]), cover: meta(r.doc, 'og:image') || coverFromId(m[1]), author: meta(r.doc, 'og:novel:author') }];
    }
    let items = parseSearchList(r.doc);
    if (!items.length) items = parseBookList(r.doc, true);
    if (!items.length) items = parseBookList(r.doc, false);
    if (items.length) return items;
  }
  return [];
}

export const sto9Site = makeSite(
  {
    id: 'sto9',
    host: STO9_HOST_RE,
    idOf: bookIdFromUrl,
    bookUrl,
    tabs: RANKS,
    async genres() {
      const out: { id: number; tab: SiteTab }[] = [];
      try {
        const seen = new Set<string>();
        (await getDoc(`${BASE}/novels/class`)).querySelectorAll('a').forEach((el) => {
          const m = /\/novels\/class\/(\d+)_1\.html/.exec(el.getAttribute('href') || '');
          const zh = clean(el.textContent);
          if (!m || !zh || seen.has(m[1])) return;
          seen.add(m[1]);
          out.push({ id: +m[1], tab: { title: zh, input: `/novels/class/${m[1]}_1.html` } });
        });
      } catch {
        /* dùng danh sách dự phòng */
      }
      if (!out.length) GENRE_FALLBACK.forEach((zh, i) => out.push({ id: i, tab: { title: zh, input: `/novels/class/${i}_1.html` } }));
      return out.sort((a, b) => a.id - b.id).map((x) => x.tab);
    },
    async list(input, page) {
      let url = absUrl(input, BASE);
      if (/_\d+\.html/.test(url)) url = url.replace(/_(\d+)\.html/, `_${page}.html`);
      else if (page > 1) return { items: [], next: '' };
      const doc = await getDoc(url);
      let items = parseBookList(doc, true);
      if (!items.length) items = parseBookList(doc, false);
      return { items, next: hasNextArrow(doc, page, /_(\d+)\.html/) ? String(page + 1) : '' };
    },
    async search(query, page) {
      return { items: page > 1 ? [] : await siteSearch(query), next: '' };
    },
    async bookDoc(id) {
      const doc = await getDoc(bookUrl(id));
      if (!meta(doc, 'og:novel:book_name') && !meta(doc, 'og:title') && !doc.querySelector('h1')) throw new Error('NO_INFO');
      return doc;
    },
    info: (doc, id) => ({
      name: meta(doc, 'og:novel:book_name') || meta(doc, 'og:title') || clean(doc.querySelector('h1')?.textContent),
      url: bookUrl(id),
      author: meta(doc, 'og:novel:author') || clean(doc.querySelector('a[href*="/author/"]')?.textContent),
      cover: meta(doc, 'og:image') || coverFromId(id),
      intro: introText(doc),
      category: meta(doc, 'og:novel:category'),
      status: meta(doc, 'og:novel:status'),
      updated: meta(doc, 'og:novel:update_time'),
    }),
    toc: (id) => fetchToc(BASE, id),
    chapter: (url, title, strip) => fetchChapter(url, title, strip),
  },
  // truyện trong thư viện đọc qua sto9.ts (có giãn cách và thử lại giữa các yêu cầu)
  { book: (url) => fetchBook(url), intro: (url) => fetchIntro(url) },
);
