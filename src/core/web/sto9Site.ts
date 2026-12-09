/**
 * Lấy dữ liệu duyệt truyện từ sto9.com (theo cách plugin vBook sto9 làm): bảng xếp hạng/thể loại, tìm kiếm, chi tiết.
 * Truyện trong thư viện: thông tin, mục lục, chương lấy bằng sto9.ts.
 */
import { httpRequest } from '../http';
import { bookIdFromUrl, fetchBook, fetchChapter, fetchIntro, fetchToc, STO9_HOST_RE } from '../sto9';
import { introText } from './jieqi';
import type { SiteAdapter, SiteItem, SiteTab } from './sites';

const BASE = 'https://sto9.com';

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const clean = (s: string | null | undefined) => String(s || '').replace(/\s+/g, ' ').trim();
const meta = (doc: Document, key: string) =>
  clean((doc.querySelector(`meta[property="${key}"]`) || doc.querySelector(`meta[name="${key}"]`))?.getAttribute('content'));

function abs(u: string): string {
  try {
    return new URL(u, BASE).toString().replace(/^http:/i, 'https:');
  } catch {
    return '';
  }
}

/** Ảnh bìa suy ra từ id: /files/article/image/{id/1000}/{id}/{id}s.jpg */
const coverFromId = (id: string) => `${BASE}/files/article/image/${Math.floor(parseInt(id, 10) / 1000)}/${id}/${id}s.jpg`;

async function get(url: string, opts: { method?: 'GET' | 'POST'; body?: string } = {}) {
  const headers: Record<string, string> = { Referer: BASE + '/' };
  if (opts.method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded';
  return httpRequest(url, { ...opts, headers, timeoutMs: 30000 });
}

async function getDoc(url: string): Promise<Document> {
  const r = await get(url);
  if (r.status >= 400) throw new Error(`HTTP ${r.status}`);
  return parse(r.body);
}

/**
 * Trang danh sách không có class ổn định: đọc các thẻ <a> theo thứ tự (link truyện -> link tác giả -> chương mới nhất).
 * Mục thật luôn có link /author/ riêng; khối "đề cử" bên cạnh thì không.
 */
function parseBookList(doc: Document, requireAuthor: boolean): SiteItem[] {
  const map = new Map<string, { name: string; cover: string; author: string; latest: string }>();
  let cur: { name: string; cover: string; author: string; latest: string } | null = null;
  doc.querySelectorAll('a').forEach((el) => {
    const href = el.getAttribute('href') || '';
    if (!href) return;
    const text = clean(el.textContent);
    const bm = /\/book\/(\d+)\.html/.exec(href);
    if (bm) {
      if (!map.has(bm[1])) map.set(bm[1], { name: '', cover: '', author: '', latest: '' });
      cur = map.get(bm[1])!;
      const img = el.querySelector('img');
      if (img && !cur.cover) cur.cover = img.getAttribute('data-original') || img.getAttribute('data-src') || img.getAttribute('src') || '';
      if (text && !cur.name && text !== '點擊閱讀' && text !== '加入書架') {
        const half = text.split(' ');
        cur.name = half.length === 2 && half[0] === half[1] ? half[0] : text;
      }
      return;
    }
    if (!cur) return;
    if (href.includes('/author/')) {
      if (!cur.author && text) cur.author = text;
    } else if (/\/txt\/\d+\//.test(href) && !cur.latest && text) cur.latest = text;
  });
  const out: SiteItem[] = [];
  for (const [id, b] of map) {
    if (!b.name || (requireAuthor && !b.author)) continue;
    const cover = !b.cover || b.cover.includes('nocover') ? coverFromId(id) : abs(b.cover);
    out.push({ name: b.name, link: `${BASE}/book/${id}.html`, cover, author: b.author, latest: b.latest });
  }
  return out;
}

/** Trang kết quả tìm kiếm: mỗi truyện một <li> (tác giả là <label> đầu, không có link /author/). */
function parseSearchList(doc: Document): SiteItem[] {
  const out: SiteItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('#article_list_content li, .newbox li').forEach((li) => {
    const a = li.querySelector('h3 a[href*="/book/"]') || li.querySelector('a[href*="/book/"]');
    const id = /\/book\/(\d+)\.html/.exec(a?.getAttribute('href') || '')?.[1];
    const name = clean(li.querySelector('h3')?.textContent || a?.textContent);
    if (!id || !name || seen.has(id)) return;
    seen.add(id);
    const img = li.querySelector('img');
    const c = img?.getAttribute('data-original') || img?.getAttribute('data-src') || img?.getAttribute('src') || '';
    out.push({
      name,
      link: `${BASE}/book/${id}.html`,
      cover: !c || c.includes('nocover') ? coverFromId(id) : abs(c),
      author: clean(li.querySelector('.labelbox label')?.textContent),
      latest: clean(li.querySelector('.zxzj a')?.textContent),
    });
  });
  return out;
}

/** Phân trang "<<  1 2 3  >  >>", href kết thúc bằng _{trang}.html */
function hasNextPage(doc: Document, page: number): boolean {
  let last = 0;
  let next = false;
  doc.querySelectorAll('a').forEach((el) => {
    const t = clean(el.textContent);
    if (t !== '>' && t !== '>>') return;
    const m = /_(\d+)\.html/.exec(el.getAttribute('href') || '');
    if (!m) return;
    const n = parseInt(m[1], 10);
    if (t === '>>') last = n;
    else if (n > page) next = true;
  });
  return last ? page < last : next;
}

async function listPage(url: string, page: number) {
  const doc = await getDoc(url);
  let items = parseBookList(doc, true);
  if (!items.length) items = parseBookList(doc, false);
  return { items, next: hasNextPage(doc, page) ? String(page + 1) : '' };
}

const RANKS: SiteTab[] = [
  { title: '人氣榜', input: '/novels/weekvisit_0_0_1.html' },
  { title: '推薦榜', input: '/novels/allvote_0_0_1.html' },
  { title: '新書榜', input: '/novels/newhot_0_0_1.html' },
  { title: '最近更新', input: '/novels/class/0_1.html' },
];
const GENRE_FALLBACK = ['全部分類', '玄幻奇幻', '武俠仙俠', '現代都市', '歷史軍事', '科幻小說', '遊戲競技', '恐怖靈異', '言情小說', '動漫同人', '其他類型'];

async function siteSearch(query: string): Promise<SiteItem[]> {
  const enc = encodeURIComponent(query);
  const attempts: { url: string; method?: 'GET' | 'POST'; body?: string }[] = [
    { url: `${BASE}/modules/article/search.php?searchkey=${enc}&searchtype=articlename` },
    { url: `${BASE}/modules/article/search.php`, method: 'POST', body: `searchkey=${enc}&searchtype=articlename` },
    { url: `${BASE}/modules/article/search.php`, method: 'POST', body: `searchkey=${enc}&searchtype=author` },
    { url: `${BASE}/search.php?searchkey=${enc}` },
    { url: `${BASE}/search?q=${enc}` },
    { url: `${BASE}/search/${enc}.html` },
  ];
  for (const a of attempts) {
    let r;
    try {
      r = await get(a.url, a);
    } catch {
      continue;
    }
    if (r.status >= 400) continue;
    const doc = parse(r.body);
    // khớp đúng tên có thể chuyển thẳng tới trang truyện
    const m = /\/book\/(\d+)\.html/.exec(r.url || '');
    if (m) {
      const name = meta(doc, 'og:novel:book_name') || meta(doc, 'og:title');
      if (name) return [{ name, link: `${BASE}/book/${m[1]}.html`, cover: meta(doc, 'og:image') || coverFromId(m[1]), author: meta(doc, 'og:novel:author') }];
    }
    let items = parseSearchList(doc);
    if (!items.length) items = parseBookList(doc, true);
    if (!items.length) items = parseBookList(doc, false);
    if (items.length) return items;
  }
  return [];
}


export const sto9Site: SiteAdapter = {
  id: 'sto9',
  label: 'sto9',
  match: (url) => STO9_HOST_RE.test(url),
  async tabs() {
    return RANKS;
  },
  async genres() {
    const out: { id: number; tab: SiteTab }[] = [];
    try {
      const seen = new Set<string>();
      (await getDoc(`${BASE}/novels/class`)).querySelectorAll('a').forEach((el) => {
        const m = /\/novels\/class\/(\d+)_1\.html/.exec(el.getAttribute('href') || '');
        const zh = clean(el.textContent);
        if (!m || !zh || seen.has(m[1])) return;
        seen.add(m[1]);
        out.push({ id: +m[1], tab: { title: zh, input: `/novels/class/${m[1]}_1.html` } });
      });
    } catch {
      /* dùng danh sách dự phòng */
    }
    if (!out.length) GENRE_FALLBACK.forEach((zh, i) => out.push({ id: i, tab: { title: zh, input: `/novels/class/${i}_1.html` } }));
    return out.sort((a, b) => a.id - b.id).map((x) => x.tab);
  },
  async list(input, page) {
    let url = abs(input);
    if (/_\d+\.html/.test(url)) url = url.replace(/_(\d+)\.html/, `_${page}.html`);
    else if (page > 1) return { items: [], next: '' };
    return listPage(url, page);
  },
  async search(query, page) {
    const q = query.trim();
    if (!q || page > 1) return { items: [], next: '' };
    return { items: await siteSearch(q), next: '' };
  },
  async detail(url) {
    const u = abs(url);
    const doc = await getDoc(u);
    const name = meta(doc, 'og:novel:book_name') || meta(doc, 'og:title') || clean(doc.querySelector('h1')?.textContent);
    if (!name) throw new Error('NO_INFO');
    const id = /\/book\/(\d+)/.exec(u)?.[1];
    // số chương: đọc mục lục (một yêu cầu nữa)
    const chapters = id ? await fetchToc(BASE, id).then((x) => x.length).catch(() => 0) : 0;
    return {
      chapters,
      name,
      url: u,
      author: meta(doc, 'og:novel:author') || clean(doc.querySelector('a[href*="/author/"]')?.textContent),
      cover: meta(doc, 'og:image') || (id ? coverFromId(id) : ''),
      intro: introText(doc),
      category: meta(doc, 'og:novel:category'),
      status: meta(doc, 'og:novel:status'),
      updated: meta(doc, 'og:novel:update_time'),
    };
  },
  bookId: (url) => bookIdFromUrl(url),
  book: (url) => fetchBook(url),
  toc(url) {
    const id = bookIdFromUrl(url);
    return id ? fetchToc(BASE, id) : Promise.resolve([]);
  },
  intro: (url) => fetchIntro(url),
  chapter: (url, title, strip) => fetchChapter(url, title, strip),
};
