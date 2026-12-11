/**
 * 书宝网 shubaow.net (giản thể, mã GBK): có lớp kiểm tra Cloudflare nên mọi trang đều đọc qua WebView thật (webpage.ts, chỉ Android),
 * giống 69shuba; trang đòi xác minh thì người dùng tự xác minh.
 *   Xếp hạng : /top/{allvisit|allvote|monthvisit|…}/ -> trang N: /top/{x}/N.html      Thể loại: /list/{id}.html -> /list/{id}/N.html
 *   Danh sách: bảng .table (tên, chương mới, tác giả…)      Truyện: /book/{id}.html (mục lục đầy đủ trong #list-chapterAll)
 *   Chương   : /book/{id}/{cid}.html (#htmlContent; chương khoá thì trang chuyển sang trang đăng ký -> báo lỗi, app không lách)
 *   Tìm kiếm : /modules/article/search.php?searchkey=(GBK) (một trang)
 */
import { chapterLines } from '../sto9';
import { blockText, clean, elementDoc, hasNextPage, itemsOf, tocLinks } from './jieqi';
import { gbkEncode } from './gbk';
import { loadPage } from './webpage';
import { makeSite } from './makeSite';
import type { SiteTab } from './sites';

const BASE = 'https://www.shubaow.net';
const HOST_RE = /^https?:\/\/(?:www\.|m\.)?shubaow\.net/i;
const BOOK_RE = /\/book\/(\d+)(?:\.html|\/|$)/;
// trang đầy đủ của site luôn có thanh trên #header (trang kiểm tra của Cloudflare thì không)
const READY = '#header';
// lời mời đăng ký chèn cuối mỗi chương (dính liền vào dòng cuối)
const AD_PHRASE = /登录后您可以点击自己的ID[\s\S]*?阅读体验！/g;
const AD_LINE = /书宝网|shubaow/i;

const bookUrl = (id: string) => `${BASE}/book/${id}.html`;
const idOf = (url: string) => BOOK_RE.exec(url)?.[1] || null;

const RANKS: SiteTab[] = [
  { title: '点击总榜', input: '/top/allvisit/' },
  { title: '推荐总榜', input: '/top/allvote/' },
  { title: '点击月榜', input: '/top/monthvisit/' },
  { title: '周排行榜', input: '/top/weekvisit/' },
  { title: '总收藏榜', input: '/top/goodnum/' },
  { title: '本站推荐', input: '/top/toptime/' },
  { title: '字数排行', input: '/top/size/' },
  { title: '最近更新', input: '/top/lastupdate/' },
  { title: '最新入库', input: '/top/postdate/' },
];
const GENRES: [number, string][] = [
  [1, '言情小说'], [2, '耽美小说'], [3, '百合小说'], [4, '科幻惊悚'], [5, '男频小说'], [6, '历史图书'], [7, '文学小说'], [8, '古典小说'],
  [9, '同人小说'], [10, '学习管理'], [11, '武侠小说'], [12, '国学名著'], [13, '出版小说'], [16, '其他小说'],
];

/** Bảng truyện (xếp hạng, thể loại, tìm kiếm): cột 1 tên, cột 2 chương mới nhất, cột 3 tác giả. */
const list = (doc: Document) =>
  itemsOf(doc.querySelectorAll('.table tr'), (tr) => {
    const td = tr.querySelectorAll('td');
    const a = td[0]?.querySelector('a[href*="/book/"]');
    const id = idOf(a?.getAttribute('href') || '');
    if (!id) return null;
    return { name: clean(a?.getAttribute('title') || a?.textContent), link: bookUrl(id), cover: '', latest: clean(td[1]?.textContent), author: clean(td[2]?.textContent) };
  });

export const shubaowSite = makeSite({
  id: 'shubaow',
  host: HOST_RE,
  dlDelay: [5000, 10000], // Cloudflare: 1 chương mỗi 5–10 giây (ngẫu nhiên)
  idOf,
  bookUrl,
  tabs: RANKS,
  genres: GENRES.map(([id, title]) => ({ title, input: `/list/${id}.html` })),
  async list(input, page) {
    // /list/1.html -> /list/1/N.html; /top/allvisit/ -> /top/allvisit/N.html
    const dir = input.replace(/\.html$/, '').replace(/\/$/, '');
    const url = new URL(page > 1 ? `${dir}/${page}.html` : input, BASE).toString();
    const { doc } = await loadPage(url, { ready: READY });
    const re = new RegExp(`${dir.replace(/[/.]/g, '\\$&')}/(\\d+)\\.html`);
    return { items: list(doc), next: hasNextPage(doc, page, re) ? String(page + 1) : '' };
  },
  async search(q, page) {
    if (page > 1) return { items: [], next: '' };
    const { doc } = await loadPage(`${BASE}/modules/article/search.php?searchkey=${gbkEncode(q)}`, { ready: READY });
    return { items: list(doc), next: '' };
  },
  async bookDoc(id) {
    const { doc } = await loadPage(bookUrl(id), { ready: READY });
    if (!doc.querySelector('h1.book-title-meta')) throw new Error('NO_INFO');
    return doc;
  },
  info(doc, id) {
    const tags = doc.querySelector('.book-status-tags');
    return {
      name: clean(doc.querySelector('h1.book-title-meta')?.textContent),
      url: bookUrl(id),
      author: clean(tags?.querySelector('a[href*="author"]')?.textContent),
      cover: '',
      intro: blockText(doc.querySelector('.book-description-text')).replace(/^🌺\s*文案[：:]\s*/, ''),
      category: clean(tags?.querySelector('a[href*="/list/"]')?.textContent),
      status: clean(tags?.querySelector('.tag-accent')?.textContent),
      updated: /发布时间[：:]\s*([\d-]+)/.exec(doc.querySelector('.book-latest-episode')?.textContent || '')?.[1] || '',
    };
  },
  async toc(id, book) {
    const chapRe = new RegExp(`/book/${id}/\\d+\\.html`);
    return tocLinks((await book()).querySelectorAll('#list-chapterAll a[href]'), BASE, (h) => chapRe.test(h));
  },
  async chapter(url, title, strip, interactive) {
    const { doc } = await loadPage(url, { ready: READY, interactive });
    const box = doc.querySelector('#htmlContent');
    if (!box) throw new Error('NO_CHAPTER'); // chương khoá: trang chuyển sang trang đăng ký
    const walker = doc.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent) n.textContent = n.textContent.replace(AD_PHRASE, '');
    return chapterLines(elementDoc(box), title, (l) => AD_LINE.test(l) || strip(l));
  },
});
