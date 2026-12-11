/**
 * 飄天文學 ptwxz.com (chuyển sang www.piaotia.com; giản thể, mã GBK, HTTP thường).
 *   Xếp hạng : /booktop{allvisit|monthvisit|allvote|monthvote|lastupdate|postdate}/0/{trang}.html
 *   Thể loại : /booksort{n}/0/{trang}.html     Danh sách: bảng <tr> (tên a[href*=bookinfo], chương mới, tác giả)
 *   Tìm kiếm : POST /modules/article/search.php (searchtype=articlename, searchkey GBK); khớp đúng tên thì chuyển thẳng tới trang truyện
 *   Truyện   : /bookinfo/{a}/{id}.html (a = id/1000; h1, 作 者：, 内容简介：)   Mục lục: /html/{a}/{id}/ (li a[href=N.html])
 *   Chương   : /html/{a}/{id}/{cid}.html (chữ nằm thẳng trong <body> sau thẻ H1)
 */
import type { BookInfo, TocItem } from '../sto9';
import { chapterLines } from '../sto9';
import { absUrl, clean, elementDoc, hasNextPage, parseHtml } from './jieqi';
import { fetchDoc } from './fetchDoc';
import { gbkEncode } from './gbk';
import type { SiteAdapter, SiteItem, SiteTab } from './sites';

const BASE = 'https://www.piaotia.com';
const HOST_RE = /^https?:\/\/(?:www\.|m\.)?(?:ptwxz|piaotia)\.(?:com|net)/i;
const CS = 'gbk';
const AD_LINE = /飘天文学|飄天文學|piaotia|ptwxz/i;

const RANKS: SiteTab[] = [
  { title: '总排行榜', input: '/booktopallvisit/0/1.html' },
  { title: '月排行榜', input: '/booktopmonthvisit/0/1.html' },
  { title: '总推荐榜', input: '/booktopallvote/0/1.html' },
  { title: '月推荐榜', input: '/booktopmonthvote/0/1.html' },
  { title: '最近更新', input: '/booktoplastupdate/0/1.html' },
  { title: '最新入库', input: '/booktoppostdate/0/1.html' },
];
const GENRES = ['玄幻魔法', '武侠修真', '都市言情', '历史军事', '网游竞技', '科幻小说', '恐怖灵异', '女生小说', '其他小说'];

const idOf = (url: string) => /\/bookinfo\/\d+\/(\d+)\.html/.exec(url)?.[1] || /\/html\/\d+\/(\d+)\//.exec(url)?.[1] || /[?&]aid=(\d+)/.exec(url)?.[1] || null;
const dir = (id: string) => Math.floor(parseInt(id, 10) / 1000);
const bookUrl = (id: string) => `${BASE}/bookinfo/${dir(id)}/${id}.html`;
const tocUrl = (id: string) => `${BASE}/html/${dir(id)}/${id}/`;
const coverFromId = (id: string) => `${BASE}/files/article/image/${dir(id)}/${id}/${id}s.jpg`;

function list(doc: Document): SiteItem[] {
  const out: SiteItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('tr').forEach((tr) => {
    const td = tr.querySelectorAll('td');
    const a = td[0]?.querySelector('a[href*="bookinfo"]');
    const id = idOf(a?.getAttribute('href') || '');
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({
      name: clean(a?.textContent),
      link: bookUrl(id),
      cover: coverFromId(id),
      latest: clean(td[1]?.textContent) || undefined,
      author: clean(td[2]?.textContent) || undefined,
    });
  });
  return out;
}

/** Ô "作 者：…" trong bảng thông tin. */
const field = (doc: Document, label: RegExp) => {
  const td = [...doc.querySelectorAll('td')].find((x) => x.children.length === 0 && label.test(clean(x.textContent).replace(/\s/g, '')));
  return clean(td?.textContent).replace(/\s/g, '').replace(label, '').replace(/^[：:]/, '');
};

async function bookDoc(url: string) {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const { doc } = await fetchDoc(bookUrl(id), { charset: CS });
  if (!doc.querySelector('h1')) throw new Error('NO_INFO');
  return { id, doc };
}

function intro(doc: Document): string {
  const hot = [...doc.querySelectorAll('span.hottext')].find((s) => /内容简介/.test(s.textContent || ''));
  const out: string[] = [];
  let cur = '';
  for (let n = hot?.nextSibling; n; n = n.nextSibling) {
    if (n.nodeName === 'BR') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else if (n.nodeType === 3) cur += n.textContent;
    else if ((n as Element).tagName === 'SPAN' || (n as Element).tagName === 'TABLE') break;
  }
  if (cur.trim()) out.push(cur.trim());
  // đoạn có khi chỉ ngăn bằng nhiều dấu cách (&nbsp;) thay vì <br>
  return out
    .join('\n')
    .replace(/[\u00a0\u3000 ]{2,}/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[\u00a0\u3000]/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function info(doc: Document, id: string) {
  return {
    name: clean(doc.querySelector('h1')?.textContent),
    url: bookUrl(id),
    author: field(doc, /^作者/),
    cover: coverFromId(id),
    intro: intro(doc),
    category: field(doc, /^类别/),
    status: field(doc, /^文章状态/),
    updated: field(doc, /^最后更新/),
  };
}

async function toc(url: string): Promise<TocItem[]> {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const base = tocUrl(id);
  const { doc } = await fetchDoc(base, { charset: CS });
  const items: TocItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('li a[href]').forEach((a) => {
    const h = a.getAttribute('href') || '';
    if (!/^\d+\.html$/.test(h)) return;
    const href = absUrl(h, base);
    if (seen.has(href)) return;
    seen.add(href);
    items.push({ title: clean(a.textContent), url: href });
  });
  return items;
}

export const piaotiaSite: SiteAdapter = {
  id: 'piaotia',
  label: 'piaotia',
  match: (url) => HOST_RE.test(url),
  async tabs() {
    return RANKS;
  },
  async genres() {
    return GENRES.map((g, i) => ({ title: g, input: `/booksort${i + 1}/0/1.html` }));
  },
  async list(input, page) {
    const { doc } = await fetchDoc(new URL(input.replace(/\/\d+\.html$/, `/${page}.html`), BASE).toString(), { charset: CS });
    return { items: list(doc), next: hasNextPage(doc, page, /\/0\/(\d+)\.html/) ? String(page + 1) : '' };
  },
  async search(query, page) {
    const q = query.trim();
    if (!q || page > 1) return { items: [], next: '' };
    const r = await fetchDoc(`${BASE}/modules/article/search.php`, {
      charset: CS,
      form: { searchtype: 'articlename', searchkey: gbkEncode(q), Submit: gbkEncode(' 搜 索 ') },
    });
    // khớp đúng tên: trang chuyển thẳng tới trang truyện
    const id = idOf(r.url);
    if (id && r.doc.querySelector('h1')) {
      const d = info(r.doc, id);
      return { items: [{ name: d.name, link: d.url, cover: d.cover, author: d.author }], next: '' };
    }
    return { items: list(r.doc), next: '' };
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
    const { doc } = await fetchDoc(url, { charset: CS });
    // chữ chương nằm thẳng trong <body>: bỏ mọi khối (tiêu đề, bảng chọn màu/cỡ chữ, thanh điều hướng, chân trang)
    const body = parseHtml(`<div>${doc.body.innerHTML}</div>`).body.firstElementChild!;
    body.querySelectorAll('div,table,h1,script,style,center,ul,a').forEach((e) => e.remove());
    if (!(body.textContent || '').trim()) throw new Error('NO_CHAPTER');
    return chapterLines(elementDoc(body), title, (l) => AD_LINE.test(l) || strip(l));
  },
};
