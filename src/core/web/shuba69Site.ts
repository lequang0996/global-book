/**
 * 69shuba.com: trang có lớp kiểm tra Cloudflare nên mọi trang đều đọc qua WebView thật (webpage.ts, chỉ trên Android);
 * khi trang đòi xác minh, WebView hiện lên để người dùng tự xác minh. Trang mã hoá GBK, cùng mẫu với sto9:
 *   Xếp hạng : /novels/{monthvisit|allvote|newhot}_{thể loại}_{0 tất cả|1 hoàn|2 đang ra}_{trang}.htm (50 truyện/trang)
 *   Truyện   : /book/{id}.htm (og:novel:*)      Mục lục: /book/{id}/ (<li data-num>)      Chương: /txt/{id}/{cid}
 *   Tìm kiếm : POST /modules/article/search.php searchkey=(GBK)&searchtype=all; trang có thể đòi Turnstile -> người dùng tự xác minh
 */
import type { BookInfo } from '../sto9';
import { chapterLines } from '../sto9';
import { detailFromMeta, introText, meta, parseNewnavList, parseToc } from './jieqi';
import { loadPage } from './webpage';
import type { SiteAdapter, SiteItem, SiteTab } from './sites';

const BASE = 'https://www.69shuba.com';
const HOST_RE = /^https?:\/\/(?:www\.|m\.)?69shuba\.[a-z]+/i;
const BOOK_RE = /\/book\/(\d+)(?:\.htm|\/|$)/;
const PAGE_SIZE = 50;

const bookUrl = (id: string) => `${BASE}/book/${id}.htm`;
const coverFromId = (id: string) => `https://cdn.cdnshu.com/files/article/image/${Math.floor(parseInt(id, 10) / 1000)}/${id}/${id}s.jpg`;
const idOf = (url: string) => BOOK_RE.exec(url)?.[1] || /\/txt\/(\d+)\//.exec(url)?.[1] || null;

// trang đầy đủ của site luôn có chân trang .foot (trang kiểm tra của Cloudflare thì không)
const READY_PAGE = '.foot';
const READY_BOOK = 'meta[property="og:novel:book_name"]';

const RANKS: SiteTab[] = [
  { title: '月榜', input: '/novels/monthvisit_0_0_1.htm' },
  { title: '推荐', input: '/novels/allvote_0_0_1.htm' },
  { title: '新书榜', input: '/novels/newhot_0_0_1.htm' },
  { title: '全本', input: '/novels/monthvisit_0_1_1.htm' },
  { title: '连载', input: '/novels/monthvisit_0_2_1.htm' },
];
const GENRES: [number, string][] = [
  [1, '玄幻魔法'], [2, '修真武侠'], [3, '言情小说'], [4, '历史军事'], [5, '游戏竞技'], [6, '科幻空间'],
  [7, '悬疑惊悚'], [8, '同人小说'], [9, '都市小说'], [10, '官场职场'], [11, '穿越时空'], [12, '青春校园'],
];

const list = (doc: Document): SiteItem[] => parseNewnavList(doc, BASE, BOOK_RE, coverFromId, bookUrl);

async function bookDoc(url: string) {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const { doc } = await loadPage(bookUrl(id), { ready: READY_BOOK });
  if (!meta(doc, 'og:novel:book_name')) throw new Error('NO_INFO');
  return { id, doc };
}

async function toc(url: string) {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const { doc } = await loadPage(`${BASE}/book/${id}/`, { ready: '#catalog li, .foot' });
  return parseToc(doc, BASE, new RegExp(`/txt/${id}/\\d+`));
}

export const shuba69Site: SiteAdapter = {
  id: '69shuba',
  label: '69shuba',
  match: (url) => HOST_RE.test(url),
  dlDelay: [5000, 10000], // Cloudflare: 1 chương mỗi 5–10 giây (ngẫu nhiên), tải 1 chương/giây bị bắt xác minh sau ~20 chương
  async tabs() {
    return RANKS;
  },
  async genres() {
    return GENRES.map(([c, zh]) => ({ title: zh, input: `/novels/monthvisit_${c}_0_1.htm` }));
  },
  async list(input, page) {
    const url = new URL(input, BASE).toString().replace(/_(\d+)\.htm$/, `_${page}.htm`);
    const items = list((await loadPage(url, { ready: READY_PAGE })).doc);
    return { items, next: items.length >= PAGE_SIZE ? String(page + 1) : '' };
  },
  async search(query, page) {
    const q = query.trim();
    if (!q || page > 1) return { items: [], next: '' };
    const r = await loadPage(`${BASE}/modules/article/search.php`, {
      method: 'POST',
      form: { searchkey: q, searchtype: 'all' },
      charset: 'GBK',
      // .error-text: trang tìm kiếm không có kết quả (không có .newnav) — thiếu nó app chờ hết giờ rồi hiện WebView lên
      ready: `.newnav, ${READY_BOOK}, .mybox .error-text`,
      // trang tìm kiếm có bước xác minh Turnstile; xác minh xong trang gửi kết quả bằng jQuery tải từ CDN này
      allow: ['cdnshu.com'],
    });
    // khớp đúng tên có thể chuyển thẳng tới trang truyện
    const id = BOOK_RE.exec(r.url)?.[1];
    const name = meta(r.doc, 'og:novel:book_name');
    if (id && name) return { items: [{ name, link: bookUrl(id), cover: meta(r.doc, 'og:image') || coverFromId(id), author: meta(r.doc, 'og:novel:author') }], next: '' };
    return { items: list(r.doc), next: '' };
  },
  async detail(url) {
    const { id, doc } = await bookDoc(url);
    const chapters = await toc(url).then((x) => x.length).catch(() => 0);
    return { ...detailFromMeta(doc, bookUrl(id), coverFromId(id)), chapters };
  },
  bookId: (url) => (HOST_RE.test(url.trim()) ? idOf(url) : null),
  async book(url): Promise<BookInfo> {
    const { id, doc } = await bookDoc(url);
    const d = detailFromMeta(doc, bookUrl(id), coverFromId(id));
    const items = await toc(url);
    if (!items.length) throw new Error('NO_TOC');
    return { id, url: d.url, title: d.name, author: d.author, cover: d.cover, intro: d.intro, toc: items };
  },
  toc,
  async intro(url) {
    return introText((await bookDoc(url)).doc);
  },
  async chapter(url, title, strip, interactive) {
    const { doc } = await loadPage(url, { ready: '.txtnav', interactive: !!interactive });
    return chapterLines(doc, title, strip);
  },
};
