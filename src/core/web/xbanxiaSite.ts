/**
 * 半夏小說 xbanxia.com (chuyển sang www.xbanxia.cc; phồn thể, UTF-8, HTTP thường).
 *   Thể loại : /list/{1..12}_{trang}.html       Danh sách: li.pop-book2 (a[title], img data-original, .pop-intro tác giả)
 *   Tìm kiếm : POST /modules/article/search_t.php (searchkey) -> li.pop-book2
 *   Truyện   : /books/{id}.html (.book-describe: h1, 作者︰, 類型︰, 狀態︰, 最近更新︰, .describe-html; mục lục đầy đủ .book-list li a)
 *   Chương   : /books/{id}/{cid}.html (#nr1, đoạn ngăn bằng <br>)
 */
import { chapterLines } from '../sto9';
import { blockText, clean, elementDoc, hasNextPage, imgSrc, itemsOf, labeled, tocLinks } from './jieqi';
import { fetchDoc } from './fetchDoc';
import { makeSite } from './makeSite';

const BASE = 'https://www.xbanxia.cc';
const HOST_RE = /^https?:\/\/(?:www\.|m\.)?xbanxia\.(?:com|cc)/i;
const BOOK_RE = /\/books\/(\d+)(?:\.html|\/)/;
const AD_LINE = /半夏小說|半夏小说|xbanxia/i;
const GENRES = ['耽美同人', '男頻熱文', '現代情感', '古裝迷情', '穿越重生', '其他言情', '臺灣言情', '網游科幻', '恐怖推理', '仙俠言情', '玄幻言情', 'BG同人'];

const bookUrl = (id: string) => `${BASE}/books/${id}.html`;
const idOf = (url: string) => BOOK_RE.exec(url)?.[1] || null;
const coverFromId = (id: string) => `https://image.xbanxia.cc/files/article/image/${Math.floor(parseInt(id, 10) / 1000)}/${id}/${id}s.jpg`;

const list = (doc: Document) =>
  itemsOf(doc.querySelectorAll('li.pop-book2, li.pop-book'), (li) => {
    const a = li.querySelector('a[href*="/books/"]');
    const id = idOf(a?.getAttribute('href') || '');
    if (!id) return null;
    return {
      name: clean(a?.getAttribute('title') || li.querySelector('.pop-tit')?.textContent),
      link: bookUrl(id),
      cover: imgSrc(li.querySelector('img'), BASE) || coverFromId(id),
      author: clean(li.querySelector('.pop-intro')?.textContent),
    };
  });

function info(doc: Document, id: string) {
  const ps = doc.querySelectorAll('.book-describe p');
  const intro = doc.querySelector('.describe-html')?.cloneNode(true) as Element | undefined;
  intro?.querySelectorAll('[id^="bn-"], span, a').forEach((e) => e.remove()); // quảng cáo + dòng "如有惡意廣告…"
  return {
    name: clean(doc.querySelector('.book-describe h1')?.textContent),
    url: bookUrl(id),
    author: labeled(ps, /^作者/),
    cover: imgSrc(doc.querySelector('.book-img img'), BASE) || coverFromId(id),
    intro: blockText(intro),
    category: labeled(ps, /^類型/),
    status: labeled(ps, /^狀態/),
    updated: labeled(ps, /^最近更新/),
  };
}

export const xbanxiaSite = makeSite({
  id: 'xbanxia',
  host: HOST_RE,
  idOf,
  bookUrl,
  genres: GENRES.map((g, i) => ({ title: g, input: `/list/${i + 1}_1.html` })),
  async list(input, page) {
    const { doc } = await fetchDoc(new URL(input.replace(/_\d+\.html$/, `_${page}.html`), BASE).toString());
    return { items: list(doc), next: hasNextPage(doc, page, /\/list\/\d+_(\d+)\.html/) ? String(page + 1) : '' };
  },
  async search(q, page) {
    if (page > 1) return { items: [], next: '' };
    const r = await fetchDoc(`${BASE}/modules/article/search_t.php`, { form: { searchkey: encodeURIComponent(q), Submit: '' } });
    // khớp đúng tên: trang chuyển thẳng tới trang truyện
    const id = idOf(r.url);
    if (id && r.doc.querySelector('.book-describe h1')) {
      const d = info(r.doc, id);
      return { items: [{ name: d.name, link: d.url, cover: d.cover, author: d.author }], next: '' };
    }
    return { items: list(r.doc), next: '' };
  },
  async bookDoc(id) {
    const { doc } = await fetchDoc(bookUrl(id));
    if (!doc.querySelector('.book-describe h1')) throw new Error('NO_INFO');
    return doc;
  },
  info,

  async toc(id, book) {
    const chapRe = new RegExp(`/books/${id}/\\d+\\.html`);
    return tocLinks((await book()).querySelectorAll('li a[href]'), BASE, (h) => chapRe.test(h));
  },
  async chapter(url, title, strip) {
    const { doc } = await fetchDoc(url);
    const box = doc.querySelector('#nr1');
    if (!box) throw new Error('NO_CHAPTER');
    // chữ chương là text + <br> trực tiếp trong #nr1; các khối div/nav sau đó là báo lỗi, chương sau, đề cử, bình luận
    return chapterLines(elementDoc(box, 'div,nav,form'), title, (l) => AD_LINE.test(l) || strip(l));
  },
});
