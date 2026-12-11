/**
 * twkan.com (台灣小說網, chữ phồn thể, UTF-8): có lớp kiểm tra Cloudflare nên mọi trang đều đọc qua WebView thật
 * (webpage.ts, chỉ trên Android), giống 69shuba. Cùng mẫu trang với sto9:
 *   Xếp hạng : /novels/{weekvisit|allvote|newhot|ticket}_{thể loại}_{0 đang ra|1 hoàn|2 tất cả}_{trang}.html (30 truyện/trang)
 *   Thể loại : /novels/class/{thể loại}_{trang}.html      Hoàn thành: /novels/full/{thể loại}_{trang}.html (15 truyện/trang)
 *   Truyện   : /book/{id}.html (og:novel:*)      Mục lục đầy đủ: /ajax_novels/chapterlist/{id}.html (<li data-num>)
 *   Chương   : /txt/{id}/{cid}      Tìm kiếm: /search/{từ khoá}/{trang}.html
 */
import type { BookInfo } from '../sto9';
import { chapterLines } from '../sto9';
import { clean, detailFromMeta, introText, meta, parseNewnavList, parseToc } from './jieqi';
import { loadPage } from './webpage';
import type { SiteAdapter, SiteItem, SiteTab } from './sites';

const BASE = 'https://twkan.com';
const HOST_RE = /^https?:\/\/(?:www\.|m\.)?twkan\.com/i;
const BOOK_RE = /\/book\/(\d+)(?:\.html|\/|$)/;

const bookUrl = (id: string) => `${BASE}/book/${id}.html`;
const coverFromId = (id: string) => `${BASE}/files/article/image/${Math.floor(parseInt(id, 10) / 1000)}/${id}/${id}s.jpg`;
const idOf = (url: string) => BOOK_RE.exec(url)?.[1] || /\/txt\/(\d+)\//.exec(url)?.[1] || /\/chapterlist\/(\d+)/.exec(url)?.[1] || null;

// trang danh sách đầy đủ có chân trang .foot (trang kiểm tra của Cloudflare thì không)
const READY_PAGE = '.foot';
const READY_BOOK = 'meta[property="og:novel:book_name"]';
// dòng quảng cáo tên trang chèn giữa chương ("本書首發 讀台灣小說就上台灣小說網…", "【記住本站域名 台灣小說網…】")
const AD_LINE = /台灣小說網|台湾小说网/;

const RANKS: SiteTab[] = [
  { title: '人氣', input: '/novels/weekvisit_0_2_1.html' },
  { title: '推薦', input: '/novels/allvote_0_2_1.html' },
  { title: '月票', input: '/novels/ticket_0_2_1.html' },
  { title: '新書', input: '/novels/newhot_0_2_1.html' },
  { title: '最近更新', input: '/novels/class/0_1.html' },
  { title: '完本', input: '/novels/full/0_1.html' },
];
const GENRES = ['玄幻奇幻', '武俠仙俠', '現代都市', '歷史軍事', '科幻小說', '遊戲競技', '恐怖靈異', '言情小說', '動漫同人', '其他類型'];

const list = (doc: Document): SiteItem[] => parseNewnavList(doc, BASE, BOOK_RE, coverFromId, bookUrl);

/** Phân trang "<< 1 2 3 > >>": có trang sau trang này không (link ">"/">>" trỏ tới số trang lớn hơn). */
function hasNext(doc: Document, page: number, re: RegExp): boolean {
  let next = false;
  doc.querySelectorAll('a[href]').forEach((a) => {
    const t = clean(a.textContent);
    if (t !== '>' && t !== '>>') return;
    const n = parseInt(re.exec(a.getAttribute('href') || '')?.[1] || '', 10);
    if (n > page) next = true;
  });
  return next;
}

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
  const chapRe = new RegExp(`/txt/${id}/\\d+`);
  // trang mục lục chỉ có vài chục chương đầu/cuối, phần còn lại trang tự nạp từ địa chỉ ajax này
  const { doc } = await loadPage(`${BASE}/ajax_novels/chapterlist/${id}.html`, { ready: 'li[data-num]' });
  const items = parseToc(doc, BASE, chapRe);
  if (items.length) return items;
  return parseToc((await loadPage(`${BASE}/book/${id}/index.html`, { ready: READY_PAGE })).doc, BASE, chapRe);
}

export const twkanSite: SiteAdapter = {
  id: 'twkan',
  label: 'twkan',
  match: (url) => HOST_RE.test(url),
  dlDelay: [5000, 10000], // Cloudflare: 1 chương mỗi 5–10 giây (ngẫu nhiên), tải 1 chương/giây bị bắt xác minh sau ~20 chương
  async tabs() {
    return RANKS;
  },
  async genres() {
    return GENRES.map((zh, i) => ({ title: zh, input: `/novels/class/${i + 1}_1.html` }));
  },
  async list(input, page) {
    const url = new URL(input, BASE).toString().replace(/_(\d+)\.html$/, `_${page}.html`);
    const { doc } = await loadPage(url, { ready: READY_PAGE });
    return { items: list(doc), next: hasNext(doc, page, /_(\d+)\.html/) ? String(page + 1) : '' };
  },
  async search(query, page) {
    const q = query.trim();
    if (!q) return { items: [], next: '' };
    const { doc } = await loadPage(`${BASE}/search/${encodeURIComponent(q)}/${page}.html`, { ready: READY_PAGE });
    return { items: list(doc), next: hasNext(doc, page, /\/(\d+)\.html/) ? String(page + 1) : '' };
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
    return chapterLines(doc, title, (l) => AD_LINE.test(l) || strip(l));
  },
};
