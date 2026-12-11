/**
 * Phần dùng chung cho các trang dựng trên cùng mẫu truyện (sto9, 69shuba…): danh sách dạng `.newnav`,
 * thẻ og:novel:*, mục lục `<li data-num><a href>`.
 */
import type { TocItem } from '../sto9';
import type { SiteDetail, SiteItem } from './sites';

export const parseHtml = (html: string) => new DOMParser().parseFromString(html, 'text/html');
export const clean = (s: string | null | undefined) => String(s || '').replace(/\s+/g, ' ').trim();
export const meta = (doc: Document, key: string) =>
  clean((doc.querySelector(`meta[property="${key}"]`) || doc.querySelector(`meta[name="${key}"]`))?.getAttribute('content'));

export function absUrl(u: string, base: string): string {
  try {
    return new URL(u, base).toString().replace(/^http:/i, 'https:');
  } catch {
    return '';
  }
}

/** Mô tả trong og:description: có thể mã hoá thực thể hai lần và chứa thẻ <br /> dạng chữ. */
export function introText(doc: Document): string {
  // khối giới thiệu đầy đủ trên trang (og:description có thể bị cắt "…")
  const box = doc.querySelector('.navtxt');
  if (box) {
    box.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    box.querySelectorAll('p').forEach((p) => p.append('\n'));
    const full = (box.textContent || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^(小说|小說)?(关键词|關鍵詞)/.test(l)) // dòng từ khoá SEO của trang
      .join('\n');
    if (full) return full;
  }
  let s = doc.querySelector('meta[property="og:description"]')?.getAttribute('content') || '';
  if (/&[#a-z0-9]+;/i.test(s)) s = parseHtml(`<p>${s.replace(/</g, '&lt;')}</p>`).body.textContent || s;
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

/** Danh sách truyện dạng `<li>`: ảnh bìa, `.newnav h3 a` tên, `.labelbox label` đầu là tác giả, `.zxzj` chương mới. */
export function parseNewnavList(doc: Document, base: string, bookRe: RegExp, coverFromId: (id: string) => string, bookUrl: (id: string) => string): SiteItem[] {
  const out: SiteItem[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('.newnav').forEach((nav) => {
    const li = nav.closest('li') || nav.parentElement || nav;
    const a = nav.querySelector('h3 a') || li.querySelector('a[href*="/book/"]');
    const id = bookRe.exec(a?.getAttribute('href') || '')?.[1];
    const name = clean(nav.querySelector('h3')?.textContent || a?.textContent);
    if (!id || !name || seen.has(id)) return;
    seen.add(id);
    const img = li.querySelector('img');
    const c = img?.getAttribute('data-original') || img?.getAttribute('data-src') || img?.getAttribute('src') || '';
    const zx = nav.querySelector('.zxzj p');
    out.push({
      name,
      link: bookUrl(id),
      cover: !c || c.includes('nocover') ? coverFromId(id) : absUrl(c, base),
      author: clean(nav.querySelector('.labelbox label')?.textContent),
      latest: clean(zx?.querySelector('a')?.textContent || zx?.lastChild?.textContent),
    });
  });
  return out;
}

/** Thông tin truyện từ thẻ og:novel:* của trang truyện. */
export function detailFromMeta(doc: Document, url: string, cover: string): Omit<SiteDetail, 'chapters'> {
  return {
    name: meta(doc, 'og:novel:book_name') || meta(doc, 'og:title') || clean(doc.querySelector('h1')?.textContent),
    url,
    author: meta(doc, 'og:novel:author') || clean(doc.querySelector('a[href*="/author/"]')?.textContent),
    cover: meta(doc, 'og:image') || cover,
    intro: introText(doc),
    category: meta(doc, 'og:novel:category'),
    status: meta(doc, 'og:novel:status'),
    updated: meta(doc, 'og:novel:update_time'),
  };
}

/** Mục lục `<li data-num><a href>` (sắp theo data-num), chỉ giữ link khớp chapRe. */
export function parseToc(doc: Document, base: string, chapRe: RegExp): TocItem[] {
  const items: { n: number; title: string; url: string }[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('li').forEach((li, i) => {
    const a = li.querySelector('a[href]');
    if (!a) return;
    const href = absUrl(a.getAttribute('href') || '', base);
    if (!chapRe.test(href) || seen.has(href)) return;
    seen.add(href);
    const n = parseInt(li.getAttribute('data-num') || '', 10);
    items.push({ n: Number.isFinite(n) ? n : i + 1, title: clean(a.textContent), url: href });
  });
  items.sort((a, b) => a.n - b.n);
  return items.map(({ title, url }) => ({ title, url }));
}

/** Các dòng chương từ một phần tử bất kỳ (bỏ thẻ không phải nội dung theo `drop`), cùng cách lọc với chapterLines. */
export function elementDoc(el: Element | string, drop = ''): Document {
  const doc = parseHtml(`<div id="content">${typeof el === 'string' ? el : el.innerHTML}</div>`);
  if (drop) doc.querySelectorAll(`#content ${drop.split(',').join(', #content ')}`).forEach((e) => e.remove());
  return doc;
}

/** Có trang sau không: một link khớp `re` (nhóm 1 là số trang) lớn hơn trang hiện tại. */
export function hasNextPage(doc: Document, page: number, re: RegExp): boolean {
  let next = false;
  doc.querySelectorAll('a[href]').forEach((a) => {
    const n = parseInt(re.exec(a.getAttribute('href') || '')?.[1] || '', 10);
    if (n > page) next = true;
  });
  return next;
}

/** Ảnh bìa từ thẻ img (ảnh lười tải để link thật trong data-original / data-src). */
export function imgSrc(img: Element | null | undefined, base: string): string {
  const c = img?.getAttribute('data-original') || img?.getAttribute('data-src') || img?.getAttribute('src') || '';
  return !c || /nocover|noimg/i.test(c) ? '' : absUrl(c, base);
}

/** Văn bản nhiều dòng (giới thiệu) từ phần tử: <br>/<p> thành xuống dòng, bỏ dòng trống. */
export function blockText(el: Element | null | undefined): string {
  if (!el) return '';
  const e = el.cloneNode(true) as Element;
  e.querySelectorAll('script,style,img').forEach((x) => x.remove());
  e.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  e.querySelectorAll('p,div').forEach((p) => p.append('\n'));
  return (e.textContent || '')
    .split('\n')
    .map((l) => l.replace(/[\u00a0\u3000]/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** Phân trang "<< 1 2 3 > >>": chỉ xét link ">" / ">>"; ">>" (trang cuối) quyết định nếu có. */
export function hasNextArrow(doc: Document, page: number, re: RegExp): boolean {
  let last = 0;
  let next = false;
  doc.querySelectorAll('a[href]').forEach((a) => {
    const t = clean(a.textContent);
    if (t !== '>' && t !== '>>') return;
    const n = parseInt(re.exec(a.getAttribute('href') || '')?.[1] || '', 10);
    if (!n) return;
    if (t === '>>') last = n;
    else if (n > page) next = true;
  });
  return last ? page < last : next;
}

/** Giá trị sau dấu hai chấm của ô có nhãn khớp `label` ("作&nbsp;&nbsp;者：射洪市", "作者︰…", "最后更新：(2022-…)"). */
export function labeled(nodes: Iterable<Element>, label: RegExp): string {
  for (const e of nodes) {
    const t = clean(e.textContent);
    if (!label.test(t.replace(/\s/g, ''))) continue;
    const i = t.search(/[：:︰]/);
    return (i >= 0 ? t.slice(i + 1) : '').trim().replace(/^\((.*)\)$/, '$1');
  }
  return '';
}

/** Danh sách link (mục lục) theo thứ tự trên trang, bỏ trùng; `test` nhận href gốc và href tuyệt đối. */
export function tocLinks(nodes: Iterable<Element>, base: string, test: (href: string, raw: string) => boolean): TocItem[] {
  const items: TocItem[] = [];
  const seen = new Set<string>();
  for (const a of nodes) {
    const raw = a.getAttribute('href') || '';
    const href = absUrl(raw, base);
    if (!raw || !test(href, raw) || seen.has(href)) continue;
    seen.add(href);
    items.push({ title: clean(a.getAttribute('title') || a.textContent), url: href });
  }
  return items;
}

/** Mỗi phần tử của danh sách truyện -> một truyện (hoặc null); bỏ truyện trùng link và truyện không có tên. */
export function itemsOf(nodes: Iterable<Element>, one: (e: Element) => SiteItem | null): SiteItem[] {
  const out: SiteItem[] = [];
  const seen = new Set<string>();
  for (const e of nodes) {
    const it = one(e);
    if (!it || !it.name || seen.has(it.link)) continue;
    seen.add(it.link);
    out.push({ ...it, author: it.author || undefined, latest: it.latest || undefined });
  }
  return out;
}
