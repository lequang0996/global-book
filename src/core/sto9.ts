/**
 * Đọc online từ sto9.com (nguồn duy nhất được hỗ trợ).
 *   Trang truyện : https://sto9.com/book/<id>.html   (tên, tác giả, ảnh bìa trong thẻ og:novel:*)
 *   Mục lục đủ   : https://sto9.com/ajax_novels/chapterlist/<id>.html  (<li data-num><a href>第1章 ...</a>)
 *   Chương       : https://sto9.com/txt/<id>/<cid>.html  (nội dung trong div.txtnav, đoạn ngăn bằng <br>)
 */
import { httpText } from './http';
import { sleep } from './platform';

export const STO9_HOST_RE = /^https?:\/\/(?:www\.|m\.)?sto9\.[a-z]+/i;

export interface TocItem {
  title: string;
  url: string;
}
export interface BookInfo {
  id: string;
  url: string;
  title: string;
  author: string;
  cover: string;
  intro: string;
  toc: TocItem[];
  /** tình trạng trên trang nguồn (连载 / 完结…), rỗng nếu trang không ghi */
  status?: string;
}

export function bookIdFromUrl(url: string): string | null {
  if (!STO9_HOST_RE.test(url.trim())) return null;
  const m = /\/book\/(\d+)/.exec(url) || /\/txt\/(\d+)\//.exec(url) || /chapterlist\/(\d+)/.exec(url);
  return m ? m[1] : null;
}

function origin(url: string): string {
  const m = /^(https?:\/\/[^/]+)/i.exec(url.trim());
  return m ? m[1].replace(/^http:/i, 'https:') : 'https://sto9.com';
}

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const meta = (doc: Document, prop: string) => doc.querySelector(`meta[property="${prop}"]`)?.getAttribute('content')?.trim() || '';

let last = 0;
async function get(url: string, delayMs = 600): Promise<string> {
  const wait = last + delayMs - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  let err: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await httpText(url, { timeoutMs: 30000, headers: { Referer: origin(url) + '/' } });
    } catch (e) {
      err = e;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw err;
}

export async function fetchBook(url: string): Promise<BookInfo> {
  const id = bookIdFromUrl(url);
  if (!id) throw new Error('UNSUPPORTED_URL');
  const root = origin(url);
  const bookUrl = `${root}/book/${id}.html`;
  const doc = parse(await get(bookUrl));
  const title = meta(doc, 'og:novel:book_name') || doc.querySelector('h1')?.textContent?.trim() || `sto9 ${id}`;
  const author = meta(doc, 'og:novel:author');
  const cover = meta(doc, 'og:image');
  const intro = introOf(doc);
  const toc = await fetchToc(root, id);
  if (!toc.length) throw new Error('NO_TOC');
  return { id, url: bookUrl, title, author, cover, intro, toc };
}

/** Mô tả nội dung: các đoạn trong .navtxt, dự phòng og:description. */
function introOf(doc: Document): string {
  const ps = [...doc.querySelectorAll('.navtxt p')].map((p) => (p.textContent || '').trim()).filter(Boolean);
  return (ps.length ? ps.join('\n') : meta(doc, 'og:description')).trim();
}

/** Chỉ lấy mô tả (cho truyện đã thêm trước khi có tính năng mô tả). */
export async function fetchIntro(url: string): Promise<string> {
  const id = bookIdFromUrl(url);
  if (!id) return '';
  return introOf(parse(await get(`${origin(url)}/book/${id}.html`)));
}

export async function fetchToc(root: string, id: string): Promise<TocItem[]> {
  const html = await get(`${root}/ajax_novels/chapterlist/${id}.html`);
  const doc = parse(html);
  const items: { n: number; title: string; url: string }[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('li').forEach((li, i) => {
    const a = li.querySelector('a[href]');
    if (!a) return;
    let href = a.getAttribute('href') || '';
    if (href.startsWith('/')) href = root + href;
    if (!/\/txt\/\d+\/\d+\.html/.test(href) || seen.has(href)) return;
    seen.add(href);
    const n = parseInt(li.getAttribute('data-num') || '', 10);
    items.push({ n: Number.isFinite(n) ? n : i + 1, title: (a.textContent || '').replace(/\s+/g, ' ').trim(), url: href });
  });
  items.sort((a, b) => a.n - b.n);
  return items.map(({ title, url }) => ({ title, url }));
}

const TERMINAL = new Set('。！？…”」』）)】.!?;；:：—~"\'》');
const OPENERS = new Set('「『“（(【《‘');
const CHAP_RE = /^\s*(第\s*[0-9零〇一二三四五六七八九十百千万萬两兩]+\s*[章节節回话話卷]|Chương\s*\d+)/;

function joinBroken(lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    const prev = out[out.length - 1];
    if (prev && prev.length >= 8 && !TERMINAL.has(prev[prev.length - 1]) && !OPENERS.has(l[0]) && !CHAP_RE.test(l) && !/^[\W_]*$/.test(l)) {
      out[out.length - 1] = prev + l;
      continue;
    }
    out.push(l);
  }
  return out;
}

/** Tải nội dung một chương; trả về các dòng (đã bỏ tiêu đề lặp, quảng cáo trong trang). */
export async function fetchChapter(url: string, title: string, strip: (l: string) => boolean): Promise<string[]> {
  return chapterLines(parse(await get(url)), title, strip);
}

/** Các dòng nội dung chương của trang mẫu "jieqi" (div.txtnav, đoạn ngăn bằng <br>) — sto9, 69shuba… */
export function chapterLines(doc: Document, title: string, strip: (l: string) => boolean): string[] {
  const box = doc.querySelector('.txtnav') || doc.querySelector('#content') || doc.body;
  box.querySelectorAll('h1,script,style,ins,.txtright,#txtright,.txtinfo,.txtad,.txtcenter,.baocuo,.page1,div[style]').forEach((e) => e.remove());
  box.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  box.querySelectorAll('p').forEach((p) => p.append('\n'));
  let lines = (box.textContent || '')
    .replace(/ /g, ' ')
    .split('\n')
    .map((l) => l.replace(/　/g, ' ').replace(/ /g, ' ').trim())
    .filter(Boolean)
    .filter((l) => !strip(l) && !/^\(本章完\)$|^（本章完）$/.test(l));
  // dòng đầu nội dung thường lặp lại tiêu đề ("第1章 歸零"); title có thể đã bỏ phần số chương ("歸零"),
  // và số chương trong nội dung có khi lệch với mục lục ("第865章" so với "第866章") -> so cả phần tên sau số chương
  const norm = (s: string) => s.replace(/\s/g, '');
  const NUM = /^第[\d零〇一二三四五六七八九十百千万萬两兩]+[章节節回]/;
  const bare = (s: string) => norm(s).replace(NUM, '').replace(/^[：:、.\-—]+/, '');
  if (lines.length && title && (norm(lines[0]) === norm(title) || (NUM.test(norm(lines[0])) && bare(lines[0]) === bare(title))))
    lines = lines.slice(1);
  return joinBroken(lines);
}
