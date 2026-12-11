/**
 * 努努書坊 kanunu8.com (thư viện văn học, giản thể, mã GBK, HTTP thường). Trang không có tìm kiếm riêng (dùng tìm kiếm của Google) nên không có tìm kiếm.
 * Link truyện không theo một mẫu số: id truyện là đường dẫn của trang truyện.
 *   Kiểu số  : /book{n}/{số}/index.html, /tuili/{số}/index.html (mục lục: a[href=N.html]), chương /book{n}/{số}/{N}.html
 *   Kiểu mới : /book5/{tên}/ (mục lục: li a[href=N.html]), chương /book5/{tên}/{N}.html (#neirong p)
 *   Kiểu cũ  : /files/{loại}/{yyyymm}/{n}.html (mục lục: a[href={n}/N.html]), chương /files/{loại}/{yyyymm}/{n}/{N}.html (một <p> trong bảng)
 *   Danh sách: /hot.html (nổi bật), /book8/ (mới cập nhật), thể loại /files/{loại}/ (trang sau theo link "下一页":
 *              2.html, 8-2.html hay list-2.html tuỳ thể loại)
 */
import type { BookInfo, TocItem } from '../sto9';
import { chapterLines } from '../sto9';
import { absUrl, clean, elementDoc, imgSrc, meta } from './jieqi';
import { fetchDoc } from './fetchDoc';
import type { SiteAdapter, SiteItem, SiteTab } from './sites';

const BASE = 'https://www.kanunu8.com';
const HOST_RE = /^https?:\/\/(?:www\.|m\.)?kanunu8\.com/i;
const CS = 'gbk';
const AD_LINE = /努努书坊|努努書坊|kanunu8/i;

const RANKS: SiteTab[] = [
  { title: '热门点击', input: '/hot.html' },
  // "最新更新" của trang chủ chuyển dần sang thư mục mới (book5 -> book8); trang đề cử /tj.html, /tj2.html của trang đã 404
  { title: '最新更新', input: '/book8/' },
];
const GENRES: [string, string][] = [
  ['国内作家', '/files/chinese/'],
  ['外国文学', '/files/world/'],
  ['青春校园', '/files/youth/'],
  ['都市生活', '/files/dushi/'],
  ['网络原创', '/files/yuanchuang/'],
  ['穿越言情', '/files/yqxs/'],
  ['玄幻奇幻', '/files/xunhuan/'],
  ['科幻', '/files/sf/'],
  ['恐怖灵异', '/files/terrorist/'],
  ['武侠', '/wuxia/'],
  ['推理', '/tuili/'],
];

const IDX_RE = /^\/((?:book\d*|[a-z]+)\/\d{1,5})\/(?:index\.html|\d+\.html)?$/;
const NEW_RE = /^\/((?:book\d*|\d+)\/[\w-]+)\/(?:\d+\.html)?$/;
const OLD_RE = /^\/((?:files\/)?[a-z]+\/\d{6}\/\d+)(?:\.html|\/\d+\.html)$/;

/** id truyện = đường dẫn trang truyện ("book4/10667/index.html", "book5/shgongzhu/" hoặc "files/xunhuan/201106/3095.html"). */
function idOf(url: string): string | null {
  let path: string;
  try {
    path = new URL(url, BASE).pathname;
  } catch {
    return null;
  }
  const x = IDX_RE.exec(path);
  if (x) return `${x[1]}/index.html`;
  const n = NEW_RE.exec(path);
  if (n) return `${n[1]}/`;
  const o = OLD_RE.exec(path);
  return o ? `${o[1]}.html` : null;
}
const bookUrl = (id: string) => `${BASE}/${id}`;
/** mẫu link trang sau của từng danh sách ("8-{p}.html"), lấy từ link "下一页" của trang đầu */
const pager = new Map<string, string>();

function list(doc: Document): SiteItem[] {
  const out: SiteItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('a[href]').forEach((a) => {
    if (a.closest('.nav-top, .nav, .header, .footer')) return;
    const href = a.getAttribute('href') || '';
    if (/^https?:/i.test(href) && !HOST_RE.test(href)) return;
    const id = idOf(href);
    let name = clean(a.querySelector('h1,h2,h3,h4')?.textContent || a.getAttribute('title') || a.textContent);
    if (!id || !name || seen.has(id)) return;
    seen.add(id);
    let author = clean(a.querySelector('span, p')?.textContent) || undefined;
    if (author && name.endsWith(author)) name = name.slice(0, -author.length).trim();
    // danh sách thể loại kiểu cũ ghi "tác giả: tên truyện"
    const m = !author && /^(.{1,30}?)[:：]\s*(.+)$/.exec(name);
    if (m) {
      author = m[1].trim();
      name = m[2].trim();
    }
    out.push({ name, link: bookUrl(id), cover: imgSrc(a.querySelector('img'), BASE), author });
  });
  return out;
}

async function bookDoc(url: string) {
  const id = idOf(url);
  if (!id) throw new Error('NO_BOOK');
  const { doc } = await fetchDoc(bookUrl(id), { charset: CS });
  return { id, doc };
}

/** Tên / tác giả lấy từ <title>: "尚公主 - 小说在线阅读 - 伊人睽睽 - 努努书坊" hoặc "无证之罪 by 紫金陈 - 小说在线阅读 - 努努书坊". */
function titleParts(doc: Document): { name: string; author: string } {
  const parts = clean(doc.title).split(/\s+-\s+/);
  const by = /^(.+?)\s+by\s+(.+)$/.exec(parts[0] || '');
  if (by) return { name: by[1], author: by[2] };
  return { name: parts[0] || '', author: parts.length >= 4 ? parts[parts.length - 2] : '' };
}

function intro(doc: Document): string {
  // khối "内容简介：…" (kiểu mới) hoặc meta description
  const td = [...doc.querySelectorAll('td, p, div')].find((e) => e.children.length < 4 && /^内容简介[：:]/.test(clean(e.textContent)));
  const t = clean(td?.textContent).replace(/^内容简介[：:]\s*/, '');
  return t || meta(doc, 'description');
}

function info(doc: Document, id: string) {
  const { name, author } = titleParts(doc);
  return {
    name,
    url: bookUrl(id),
    author,
    cover: imgSrc(doc.querySelector('img[src*="/files/"], img[src*="/img/"], img[src*="kanunu8"]'), BASE),
    intro: intro(doc),
    category: '',
    status: '',
    updated: '',
  };
}

function tocOf(doc: Document, id: string): TocItem[] {
  const base = bookUrl(id);
  // kiểu cũ ("…/3095.html"): chương nằm trong một thư mục số bên cạnh ("3095/" hay "1726/", không luôn trùng tên file);
  // kiểu mới và kiểu số: "N.html" cùng thư mục
  const old = id.endsWith('.html') && !id.endsWith('/index.html');
  const re = old ? /^\d+\/\d+\.html$/ : /^\d+\.html$/;
  const items: TocItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('a[href]').forEach((a) => {
    const h = a.getAttribute('href') || '';
    if (!re.test(h)) return;
    const href = absUrl(h, base);
    if (seen.has(href)) return;
    seen.add(href);
    items.push({ title: clean(a.textContent), url: href });
  });
  return items;
}

export const kanunu8Site: SiteAdapter = {
  id: 'kanunu8',
  label: 'kanunu8',
  match: (url) => HOST_RE.test(url),
  noSearch: true,
  async tabs() {
    return RANKS;
  },
  async genres() {
    return GENRES.map(([title, input]) => ({ title, input }));
  },
  async list(input, page) {
    const first = new URL(input, BASE).toString();
    let url = first;
    if (page > 1) {
      const tpl = pager.get(input);
      if (!tpl) return { items: [], next: '' };
      url = absUrl(tpl.replace('{p}', String(page)), first);
    }
    const { doc } = await fetchDoc(url, { charset: CS });
    const links = [...doc.querySelectorAll('a[href]')];
    const nx = links.find((a) => clean(a.textContent) === '下一页')?.getAttribute('href') || '';
    if (page === 1 && /\d+\.html$/.test(nx)) pager.set(input, nx.replace(/\d+(\.html)$/, '{p}$1'));
    const last = parseInt(/(\d+)\.html$/.exec(links.find((a) => clean(a.textContent) === '末页')?.getAttribute('href') || '')?.[1] || '0', 10);
    return { items: list(doc), next: pager.has(input) && page < last ? String(page + 1) : '' };
  },
  async search() {
    return { items: [], next: '' };
  },
  async detail(url) {
    const { id, doc } = await bookDoc(url);
    return { ...info(doc, id), chapters: tocOf(doc, id).length };
  },
  bookId: (url) => (HOST_RE.test(url.trim()) ? idOf(url) : null),
  async book(url): Promise<BookInfo> {
    const { id, doc } = await bookDoc(url);
    const d = info(doc, id);
    const items = tocOf(doc, id);
    if (!items.length) throw new Error('NO_TOC');
    return { id, url: d.url, title: d.name, author: d.author, cover: d.cover, intro: d.intro, toc: items };
  },
  async toc(url) {
    const { id, doc } = await bookDoc(url);
    return tocOf(doc, id);
  },
  async intro(url) {
    return intro((await bookDoc(url)).doc);
  },
  async chapter(url, title, strip) {
    const { doc } = await fetchDoc(url, { charset: CS });
    // nội dung là một <p> dài (trong #neirong ở kiểu mới, trong bảng ở kiểu cũ)
    let best: Element | null = doc.querySelector('#neirong');
    if (!best) {
      let len = 0;
      doc.querySelectorAll('p').forEach((p) => {
        const n = (p.textContent || '').length;
        if (n > len) {
          len = n;
          best = p;
        }
      });
    }
    if (!best) throw new Error('NO_CHAPTER');
    return chapterLines(elementDoc(best), title, (l) => AD_LINE.test(l) || strip(l));
  },
};
