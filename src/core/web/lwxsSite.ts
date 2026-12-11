/**
 * 樂文小說 lwxs.com (chuyển sang www.ilwxs.com; giản thể, UTF-8, HTTP thường). Ô tìm kiếm của trang đang hỏng (lỗi 500) nên không có tìm kiếm.
 *   Xếp hạng : /monthvisit/, /goodnum/, /goodnew/, /lastupdate/, /postdate/  (trang N: /monthvisit/N/)
 *   Thể loại : /leibie{1..10}_{trang}.html     Danh sách: #alistbox (.title h2 a, .title span 作者, .intro, .sys a chương mới)
 *   Truyện   : /info-{id}.html (h1.f21h, em 作者, .intro)   Mục lục: /shu/{id}/ (#list dl: dt "最新章节" rồi dt "正文" -> các dd sau đó)
 *   Chương   : /shu/{id}/{cid}.html (#content <p>)
 */
import type { BookInfo, TocItem } from '../sto9';
import { chapterLines } from '../sto9';
import { absUrl, blockText, clean, elementDoc, hasNextPage, imgSrc } from './jieqi';
import { fetchDoc } from './fetchDoc';
import type { SiteAdapter, SiteItem, SiteTab } from './sites';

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

function list(doc: Document): SiteItem[] {
  const out: SiteItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('#alistbox').forEach((box) => {
    const a = box.querySelector('.title h2 a') || box.querySelector('a[href*="info-"]');
    const id = idOf(a?.getAttribute('href') || '') || idOf(box.querySelector('a[href*="info-"]')?.getAttribute('href') || '');
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({
      name: clean(a?.textContent || box.querySelector('img')?.getAttribute('alt')),
      link: bookUrl(id),
      cover: imgSrc(box.querySelector('img'), BASE),
      author: clean(box.querySelector('.title span')?.textContent).replace(/^作者[：:]\s*/, '') || undefined,
      latest: clean(box.querySelector('.sys a')?.textContent) || undefined,
    });
  });
  return out;
}

async function bookDoc(url: string) {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const { doc } = await fetchDoc(bookUrl(id));
  if (!doc.querySelector('h1')) throw new Error('NO_INFO');
  return { id, doc };
}

function intro(doc: Document): string {
  return blockText(doc.querySelector('.box_info .intro, .intro'))
    .split('\n')
    .filter((l) => !/^关于.*[：:]$/.test(l)) // dòng "关于{tên}："
    .join('\n');
}

const field = (doc: Document, label: RegExp) => {
  const td = [...doc.querySelectorAll('.box_info td')].find((x) => label.test(clean(x.textContent)));
  return clean(td?.textContent).replace(label, '').replace(/^[：:]\s*/, '').replace(/^\((.*)\)$/, '$1');
};

function info(doc: Document, id: string) {
  const h1 = doc.querySelector('h1')?.cloneNode(true) as Element | undefined;
  const author = clean(h1?.querySelector('em a, em')?.textContent).replace(/^作者[：:]\s*/, '');
  h1?.querySelector('em')?.remove();
  return {
    name: clean(h1?.textContent),
    url: bookUrl(id),
    author,
    cover: imgSrc(doc.querySelector('.box_info img, .pic img, img[alt]'), BASE),
    intro: intro(doc),
    category: field(doc, /^小说分类/),
    status: field(doc, /^小说状态/),
    updated: field(doc, /^最后更新|^更新时间/),
  };
}

async function toc(url: string): Promise<TocItem[]> {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const { doc } = await fetchDoc(`${BASE}/shu/${id}/`);
  const chapRe = new RegExp(`/shu/${id}/\\d+\\.html`);
  const kids = [...doc.querySelectorAll('#list dl > *')];
  // khối đầu là "最新章节" (vài chương mới nhất, lặp lại); mục lục thật bắt đầu sau dt thứ hai ("正文")
  const dts = kids.map((e, i) => (e.tagName === 'DT' ? i : -1)).filter((i) => i >= 0);
  const from = dts.length > 1 ? dts[1] : 0;
  const items: TocItem[] = [];
  const seen = new Set<string>();
  kids.slice(from).forEach((e) => {
    const a = e.querySelector('a[href]');
    const href = absUrl(a?.getAttribute('href') || '', BASE);
    if (!a || !chapRe.test(href) || seen.has(href)) return;
    seen.add(href);
    items.push({ title: clean(a.textContent), url: href });
  });
  return items;
}

export const lwxsSite: SiteAdapter = {
  id: 'lwxs',
  label: 'lwxs',
  match: (url) => HOST_RE.test(url),
  noSearch: true,
  async tabs() {
    return RANKS;
  },
  async genres() {
    return GENRES.map((g, i) => ({ title: g, input: `/leibie${i + 1}_1.html` }));
  },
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
  async search() {
    return { items: [], next: '' };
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
  async chapter(url, title, strip) {
    const { doc } = await fetchDoc(url);
    const box = doc.querySelector('#content');
    if (!box) throw new Error('NO_CHAPTER');
    return chapterLines(elementDoc(box, '.bottem,.bottem1,.bottem2'), title, (l) => AD_LINE.test(l) || strip(l));
  },
};
