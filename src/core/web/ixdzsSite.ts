/**
 * 愛下電子書: ixdzs.tw (phồn thể) và ixdzs8.com (giản thể), cùng mẫu trang và cùng mã truyện.
 * Trang trả 403 cho yêu cầu HTTP không phải từ trình duyệt nên mọi trang đều đọc qua WebView thật (webpage.ts, chỉ Android),
 * giống twkan / 69shuba; app không lách lớp kiểm tra, trang đòi xác minh thì người dùng tự xác minh.
 *   Xếp hạng : /hot/ (tổng), /hot/day/, /hot/month/, /new/ (mới cập nhật), /end/ (hoàn thành)  -> ?page=N, 20 truyện/trang
 *   Thể loại : /sort/{id}/index-0-0-0-{trang}.html  (độ dài-trạng thái-sắp xếp-trang; 0 = tất cả, mới nhất)
 *   Truyện   : /read/{id}/ (og:novel:*, giới thiệu #intro)   Mục lục đầy đủ: POST /novel/html (bid={id}) -> <li><a>
 *   Chương   : /read/{id}/p{n}.html (article.page-content)   Tìm kiếm: /bsearch?q={từ khoá}&page=N
 */
import type { BookInfo, TocItem } from '../sto9';
import { chapterLines } from '../sto9';
import { absUrl, clean, detailFromMeta, meta, parseToc } from './jieqi';
import { loadPage } from './webpage';
import type { SiteAdapter, SiteItem, SiteTab } from './sites';

const BOOK_RE = /\/read\/(\d+)(?:\/|$)/;
const READY_PAGE = 'footer';
const READY_BOOK = 'meta[property="og:novel:book_name"]';
const READY_CHAPTER = 'article.page-content';
// dòng quảng cáo tên trang (nếu có) chèn trong chương
const AD_LINE = /愛下電子書|爱下电子书|ixdzs/i;

const GENRE_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 18, 0];
const GENRES_TW = ['玄幻奇幻', '修真仙俠', '都市生活', '歷史軍事', '遊戲競技', '科幻末世', '現代言情', '耽美純愛', '古代言情', '傳統武俠', '懸疑靈異', '二次元同人', '其他小說'];
const GENRES_CN = ['玄幻奇幻', '修真仙侠', '都市生活', '历史军事', '游戏竞技', '科幻末世', '现代言情', '耽美纯爱', '古代言情', '传统武侠', '悬疑灵异', '二次元同人', '其他小说'];

function makeIxdzs(o: { id: string; label: string; base: string; host: RegExp; simplified: boolean }): SiteAdapter {
  const { base } = o;
  const bookUrl = (id: string) => `${base}/read/${id}/`;
  const idOf = (url: string) => BOOK_RE.exec(url)?.[1] || null;
  const RANKS: SiteTab[] = o.simplified
    ? [
        { title: '总榜', input: '/hot/' },
        { title: '日榜', input: '/hot/day/' },
        { title: '月榜', input: '/hot/month/' },
        { title: '最近更新', input: '/new/' },
        { title: '完结', input: '/end/' },
      ]
    : [
        { title: '總榜', input: '/hot/' },
        { title: '日榜', input: '/hot/day/' },
        { title: '月榜', input: '/hot/month/' },
        { title: '最近更新', input: '/new/' },
        { title: '完結', input: '/end/' },
      ];

  /** Danh sách truyện (li.burl): ảnh bìa, tên, tác giả, chương mới nhất. */
  function list(doc: Document): SiteItem[] {
    const out: SiteItem[] = [];
    const seen = new Set<string>();
    doc.querySelectorAll('li.burl').forEach((li) => {
      const a = li.querySelector('.bname a[href], h3 a[href]') || li.querySelector('a[href*="/read/"]');
      const id = idOf(a?.getAttribute('href') || li.getAttribute('data-url') || '');
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push({
        name: clean(a?.getAttribute('title') || a?.textContent),
        link: bookUrl(id),
        cover: absUrl(li.querySelector('img')?.getAttribute('src') || '', base),
        author: clean(li.querySelector('.bauthor')?.textContent) || undefined,
        latest: clean(li.querySelector('.l-chapter')?.textContent) || undefined,
      });
    });
    return out;
  }

  /** Phân trang: có link "»" hoặc số trang lớn hơn trang hiện tại. */
  function hasNext(doc: Document, page: number, re: RegExp): boolean {
    let next = false;
    doc.querySelectorAll('a[href]').forEach((a) => {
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

  function intro(doc: Document): string {
    const box = doc.querySelector('#intro');
    if (box) {
      box.querySelectorAll('span,a,button').forEach((e) => e.remove()); // nút "展開"
      box.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
      const t = (box.textContent || '')
        .replace(/[\u00a0\u3000 ]{2,}/g, '\n') // trang thụt đầu đoạn bằng nhiều dấu cách
        .split('\n')
        .map((l) => l.replace(/[ 　]/g, ' ').trim())
        .filter(Boolean)
        .join('\n');
      if (t) return t;
    }
    return meta(doc, 'og:description');
  }

  async function toc(url: string): Promise<TocItem[]> {
    const id = idOf(url);
    if (!id) throw new Error('NO_BOOK');
    const chapRe = new RegExp(`/read/${id}/p\\d+\\.html`);
    // trang truyện chỉ có ~100 chương; mục lục đầy đủ trang tự nạp bằng POST này khi bấm "查看完整章節目錄"
    const { doc } = await loadPage(`${base}/novel/html`, { method: 'POST', form: { bid: id }, ready: 'li a' });
    const items = parseToc(doc, base, chapRe);
    if (items.length) return items;
    return parseToc((await loadPage(bookUrl(id), { ready: READY_BOOK })).doc, base, chapRe);
  }

  return {
    id: o.id,
    label: o.label,
    match: (url) => o.host.test(url),
    dlDelay: [2000, 4000], // đọc qua WebView: chậm hơn trang thường để không bị chặn khi tải nhiều chương
    async tabs() {
      return RANKS;
    },
    async genres() {
      const names = o.simplified ? GENRES_CN : GENRES_TW;
      return GENRE_IDS.map((g, i) => ({ title: names[i], input: `/sort/${g}/index-0-0-0-1.html` }));
    },
    async list(input, page) {
      let url: string;
      let re: RegExp;
      if (/index-\d+-\d+-\d+-\d+\.html$/.test(input)) {
        url = new URL(input.replace(/-\d+\.html$/, `-${page}.html`), base).toString();
        re = /index-\d+-\d+-\d+-(\d+)\.html/;
      } else {
        url = new URL(input, base).toString() + (page > 1 ? `?page=${page}` : '');
        re = /[?&]page=(\d+)/;
      }
      const { doc } = await loadPage(url, { ready: READY_PAGE });
      return { items: list(doc), next: hasNext(doc, page, re) ? String(page + 1) : '' };
    },
    async search(query, page) {
      const q = query.trim();
      if (!q) return { items: [], next: '' };
      const { doc } = await loadPage(`${base}/bsearch?q=${encodeURIComponent(q)}${page > 1 ? `&page=${page}` : ''}`, { ready: READY_PAGE });
      return { items: list(doc), next: hasNext(doc, page, /[?&]page=(\d+)/) ? String(page + 1) : '' };
    },
    async detail(url) {
      const { id, doc } = await bookDoc(url);
      const chapters = await toc(url).then((x) => x.length).catch(() => 0);
      return { ...detailFromMeta(doc, bookUrl(id), ''), intro: intro(doc), chapters };
    },
    bookId: (url) => (o.host.test(url.trim()) ? idOf(url) : null),
    async book(url): Promise<BookInfo> {
      const { id, doc } = await bookDoc(url);
      const d = detailFromMeta(doc, bookUrl(id), '');
      const items = await toc(url);
      if (!items.length) throw new Error('NO_TOC');
      return { id, url: d.url, title: d.name, author: d.author, cover: d.cover, intro: intro(doc), toc: items };
    },
    toc,
    async intro(url) {
      return intro((await bookDoc(url)).doc);
    },
    async chapter(url, title, strip, interactive) {
      const { doc } = await loadPage(url, { ready: READY_CHAPTER, interactive: !!interactive });
      const art = doc.querySelector(READY_CHAPTER);
      if (!art) throw new Error('NO_CHAPTER');
      // chỉ lấy phần nội dung chương (chapterLines đọc #content)
      const box = new DOMParser().parseFromString(`<div id="content">${art.innerHTML}</div>`, 'text/html');
      return chapterLines(box, title, (l) => AD_LINE.test(l) || strip(l));
    },
  };
}

export const ixdzsSite = makeIxdzs({ id: 'ixdzs', label: 'ixdzs', base: 'https://ixdzs.tw', host: /^https?:\/\/(?:www\.|m\.)?ixdzs\.tw/i, simplified: false });
export const ixdzs8Site = makeIxdzs({ id: 'ixdzs8', label: 'ixdzs8', base: 'https://ixdzs8.com', host: /^https?:\/\/(?:www\.|m\.)?ixdzs8\.com/i, simplified: true });
