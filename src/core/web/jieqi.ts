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
