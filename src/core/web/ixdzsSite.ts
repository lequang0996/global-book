/**
 * 愛下電子書: ixdzs.tw (phồn thể) và ixdzs8.com (giản thể), cùng mẫu trang và cùng mã truyện.
 * Trang trả 403 cho yêu cầu HTTP không phải từ trình duyệt nên mọi trang đều đọc qua WebView thật (webpage.ts, chỉ Android),
 * giống twkan / 69shuba; app không lách lớp kiểm tra, trang đòi xác minh thì người dùng tự xác minh.
 *   Xếp hạng : /hot/ (tổng), /hot/day/, /hot/month/, /new/ (mới cập nhật), /end/ (hoàn thành)  -> ?page=N, 20 truyện/trang
 *   Thể loại : /sort/{id}/index-0-0-0-{trang}.html  (độ dài-trạng thái-sắp xếp-trang; 0 = tất cả, mới nhất)
 *   Truyện   : /read/{id}/ (og:novel:*, giới thiệu #intro)   Mục lục đầy đủ: POST /novel/html (bid={id}) -> <li><a>
 *   Chương   : /read/{id}/p{n}.html (article.page-content)   Tìm kiếm: /bsearch?q={từ khoá}&page=N
 */
import { chapterLines } from '../sto9';
import { absUrl, clean, detailFromMeta, elementDoc, hasNextPage, itemsOf, meta, parseToc } from './jieqi';
import { loadPage } from './webpage';
import { makeSite } from './makeSite';
import type { SiteAdapter, SiteTab } from './sites';

const BOOK_RE = /\/read\/(\d+)(?:\/|$)/;
const READY_PAGE = 'footer';
const READY_BOOK = 'meta[property="og:novel:book_name"]';
const READY_CHAPTER = 'article.page-content';
// dòng quảng cáo tên trang (nếu có) chèn trong chương
const AD_LINE = /愛下電子書|爱下电子书|ixdzs/i;

const GENRE_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 18, 0];
const GENRES_TW = ['玄幻奇幻', '修真仙俠', '都市生活', '歷史軍事', '遊戲競技', '科幻末世', '現代言情', '耽美純愛', '古代言情', '傳統武俠', '懸疑靈異', '二次元同人', '其他小說'];
const GENRES_CN = ['玄幻奇幻', '修真仙侠', '都市生活', '历史军事', '游戏竞技', '科幻末世', '现代言情', '耽美纯爱', '古代言情', '传统武侠', '悬疑灵异', '二次元同人', '其他小说'];

function makeIxdzs(o: { id: string; base: string; host: RegExp; simplified: boolean }): SiteAdapter {
  const { base } = o;
  const bookUrl = (id: string) => `${base}/read/${id}/`;
  const idOf = (url: string) => BOOK_RE.exec(url)?.[1] || null;
  const t = (tw: string, cn: string) => (o.simplified ? cn : tw);
  const RANKS: SiteTab[] = [
    { title: t('總榜', '总榜'), input: '/hot/' },
    { title: '日榜', input: '/hot/day/' },
    { title: '月榜', input: '/hot/month/' },
    { title: '最近更新', input: '/new/' },
    { title: t('完結', '完结'), input: '/end/' },
  ];

  /** Danh sách truyện (li.burl): ảnh bìa, tên, tác giả, chương mới nhất. */
  const list = (doc: Document) =>
    itemsOf(doc.querySelectorAll('li.burl'), (li) => {
      const a = li.querySelector('.bname a[href], h3 a[href]') || li.querySelector('a[href*="/read/"]');
      const id = idOf(a?.getAttribute('href') || li.getAttribute('data-url') || '');
      if (!id) return null;
      return {
        name: clean(a?.getAttribute('title') || a?.textContent),
        link: bookUrl(id),
        cover: absUrl(li.querySelector('img')?.getAttribute('src') || '', base),
        author: clean(li.querySelector('.bauthor')?.textContent),
        latest: clean(li.querySelector('.l-chapter')?.textContent),
      };
    });

  function intro(doc: Document): string {
    const box = doc.querySelector('#intro');
    if (box) {
      box.querySelectorAll('span,a,button').forEach((e) => e.remove()); // nút "展開"
      box.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
      const txt = (box.textContent || '')
        .replace(/[\u00a0\u3000 ]{2,}/g, '\n') // trang thụt đầu đoạn bằng nhiều dấu cách
        .split('\n')
        .map((l) => l.replace(/[\u00a0\u3000]/g, ' ').trim())
        .filter(Boolean)
        .join('\n');
      if (txt) return txt;
    }
    return meta(doc, 'og:description');
  }

  return makeSite({
    id: o.id,
    host: o.host,
    dlDelay: [2000, 4000], // đọc qua WebView: chậm hơn trang thường để không bị chặn khi tải nhiều chương
    idOf,
    bookUrl,
    tabs: RANKS,
    genres: GENRE_IDS.map((g, i) => ({ title: (o.simplified ? GENRES_CN : GENRES_TW)[i], input: `/sort/${g}/index-0-0-0-1.html` })),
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
      return { items: list(doc), next: hasNextPage(doc, page, re) ? String(page + 1) : '' };
    },
    async search(q, page) {
      const { doc } = await loadPage(`${base}/bsearch?q=${encodeURIComponent(q)}${page > 1 ? `&page=${page}` : ''}`, { ready: READY_PAGE });
      return { items: list(doc), next: hasNextPage(doc, page, /[?&]page=(\d+)/) ? String(page + 1) : '' };
    },
    async bookDoc(id) {
      const { doc } = await loadPage(bookUrl(id), { ready: READY_BOOK });
      if (!meta(doc, 'og:novel:book_name')) throw new Error('NO_INFO');
      return doc;
    },
    info: (doc, id) => ({ ...detailFromMeta(doc, bookUrl(id), ''), intro: intro(doc) }),
    async toc(id, book) {
      const chapRe = new RegExp(`/read/${id}/p\\d+\\.html`);
      // trang truyện chỉ có ~100 chương; mục lục đầy đủ trang tự nạp bằng POST này khi bấm "查看完整章節目錄"
      const { doc } = await loadPage(`${base}/novel/html`, { method: 'POST', form: { bid: id }, ready: 'li a' });
      const items = parseToc(doc, base, chapRe);
      return items.length ? items : parseToc(await book(), base, chapRe);
    },
    async chapter(url, title, strip, interactive) {
      const { doc } = await loadPage(url, { ready: READY_CHAPTER, interactive });
      const art = doc.querySelector(READY_CHAPTER);
      if (!art) throw new Error('NO_CHAPTER');
      return chapterLines(elementDoc(art), title, (l) => AD_LINE.test(l) || strip(l));
    },
  });
}

export const ixdzsSite = makeIxdzs({ id: 'ixdzs', base: 'https://ixdzs.tw', host: /^https?:\/\/(?:www\.|m\.)?ixdzs\.tw/i, simplified: false });
export const ixdzs8Site = makeIxdzs({ id: 'ixdzs8', base: 'https://ixdzs8.com', host: /^https?:\/\/(?:www\.|m\.)?ixdzs8\.com/i, simplified: true });
