/**
 * 樂文小說 lwxs.com (chuyển sang www.ilwxs.com; giản thể, UTF-8, HTTP thường). Ô tìm kiếm của trang đang hỏng (lỗi 500) nên không có tìm kiếm.
 *   Xếp hạng : /monthvisit/, /goodnum/, /goodnew/, /lastupdate/, /postdate/  (trang N: /monthvisit/N/)
 *   Thể loại : /leibie{1..10}_{trang}.html     Danh sách: #alistbox (.title h2 a, .title span 作者, .intro, .sys a chương mới)
 *   Truyện   : /info-{id}.html (h1.f21h, em 作者, .intro)   Mục lục: /shu/{id}/ (#list dl: dt "最新章节" rồi dt "正文" -> các dd sau đó)
 *   Chương   : /shu/{id}/{cid}.html (#content <p>)
 */
import { chapterLines } from '../sto9';
import { blockText, clean, elementDoc, hasNextPage, imgSrc, itemsOf, labeled, tocLinks } from './jieqi';
import { fetchDoc } from './fetchDoc';
import { makeSite } from './makeSite';
import type { SiteTab } from './sites';

const BASE = 'https://www.ilwxs.com';
const HOST_RE = /^https?:\/\/(?:www\.|m\.)?i?lwxs\.(?:com|net|la|cc)/i;
const AD_LINE = /乐文小说|樂文小說|lwxs/i;

const RANKS: SiteTab[] = [
  { title: '月点击榜', input: '/monthvisit/' },
  { title: '总收藏榜', input: '/goodnum/' },
  { title: '新书榜单', input: '/goodnew/' },
  { title: '今日更新', input: '/lastupdate/' },
  { title: '上架新书', input: '/postdate/' },
];
const GENRES = ['玄幻魔法', '武侠修真', '都市言情', '历史军事', '侦探推理', '网游动漫', '科幻小说', '恐怖灵异', '散文诗词', '其他类型'];

const idOf = (url: string) => /\/info-(\d+)\.html/.exec(url)?.[1] || /\/shu\/(\d+)(?:\/|$)/.exec(url)?.[1] || null;
const bookUrl = (id: string) => `${BASE}/info-${id}.html`;

const list = (doc: Document) =>
  itemsOf(doc.querySelectorAll('#alistbox'), (box) => {
    const a = box.querySelector('.title h2 a') || box.querySelector('a[href*="info-"]');
    const id = idOf(a?.getAttribute('href') || '') || idOf(box.querySelector('a[href*="info-"]')?.getAttribute('href') || '');
    if (!id) return null;
    return {
      name: clean(a?.textContent || box.querySelector('img')?.getAttribute('alt')),
      link: bookUrl(id),
      cover: imgSrc(box.querySelector('img'), BASE),
      author: clean(box.querySelector('.title span')?.textContent).replace(/^作者[：:]\s*/, ''),
      latest: clean(box.querySelector('.sys a')?.textContent),
    };
  });

export const lwxsSite = makeSite({
  id: 'lwxs',
  host: HOST_RE,
  noSearch: true,
  idOf,
  bookUrl,
  tabs: RANKS,
  genres: GENRES.map((g, i) => ({ title: g, input: `/leibie${i + 1}_1.html` })),
  async list(input, page) {
    let url: string;
    let re: RegExp;
    if (/_\d+\.html$/.test(input)) {
      url = new URL(input.replace(/_\d+\.html$/, `_${page}.html`), BASE).toString();
      re = /leibie\d+_(\d+)\.html/;
    } else {
      url = new URL(page > 1 ? `${input}${page}/` : input, BASE).toString();
      re = new RegExp(`${input.replace(/\//g, '\\/')}(\\d+)\\/`);
    }
    const { doc } = await fetchDoc(url);
    return { items: list(doc), next: hasNextPage(doc, page, re) ? String(page + 1) : '' };
  },
  async bookDoc(id) {
    const { doc } = await fetchDoc(bookUrl(id));
    if (!doc.querySelector('h1')) throw new Error('NO_INFO');
    return doc;
  },
  info(doc, id) {
    const h1 = doc.querySelector('h1')?.cloneNode(true) as Element | undefined;
    const author = clean(h1?.querySelector('em a, em')?.textContent).replace(/^作者[：:]\s*/, '');
    h1?.querySelector('em')?.remove();
    const tds = doc.querySelectorAll('.box_info td');
    return {
      name: clean(h1?.textContent),
      url: bookUrl(id),
      author,
      cover: imgSrc(doc.querySelector('.box_info img, .pic img, img[alt]'), BASE),
      intro: blockText(doc.querySelector('.box_info .intro, .intro'))
        .split('\n')
        .filter((l) => !/^关于.*[：:]$/.test(l)) // dòng "关于{tên}："
        .join('\n'),
      category: labeled(tds, /^小说分类/),
      status: labeled(tds, /^小说状态/),
      updated: labeled(tds, /^最后更新|^更新时间/),
    };
  },
  async toc(id) {
    const { doc } = await fetchDoc(`${BASE}/shu/${id}/`);
    const chapRe = new RegExp(`/shu/${id}/\\d+\\.html`);
    const kids = [...doc.querySelectorAll('#list dl > *')];
    // khối đầu là "最新章节" (vài chương mới nhất, lặp lại); mục lục thật bắt đầu sau dt thứ hai ("正文")
    const dts = kids.map((e, i) => (e.tagName === 'DT' ? i : -1)).filter((i) => i >= 0);
    const links = kids.slice(dts.length > 1 ? dts[1] : 0).map((e) => e.querySelector('a[href]')).filter((a): a is Element => !!a);
    return tocLinks(links, BASE, (h) => chapRe.test(h));
  },
  async chapter(url, title, strip) {
    const { doc } = await fetchDoc(url);
    const box = doc.querySelector('#content');
    if (!box) throw new Error('NO_CHAPTER');
    return chapterLines(elementDoc(box, '.bottem,.bottem1,.bottem2'), title, (l) => AD_LINE.test(l) || strip(l));
  },
});
