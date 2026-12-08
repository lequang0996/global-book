/** Đọc EPUB (zip + OPF + XHTML) thành danh sách chương, không cần thư viện nặng. */
import { unzipSync, strFromU8 } from 'fflate';
import { cleanLines } from './text';

export interface EpubBook {
  title: string;
  author: string;
  cover: string; // data URL
  intro: string;
  chapters: { title: string; lines: string[] }[];
}

function resolve(base: string, href: string): string {
  const parts = (base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : '').split('/').filter(Boolean);
  for (const seg of decodeURIComponent(href.split('#')[0]).split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

function textOf(doc: Document): string[] {
  doc.querySelectorAll('script,style,nav').forEach((e) => e.remove());
  const body = doc.body || doc.documentElement;
  const out: string[] = [];
  const block = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|SECTION|ARTICLE|TR|PRE)$/;
  const walk = (node: Node, buf: string[]) => {
    for (const ch of Array.from(node.childNodes)) {
      if (ch.nodeType === 3) buf.push(ch.textContent || '');
      else if (ch.nodeType === 1) {
        const el = ch as Element;
        if (el.tagName === 'BR') {
          out.push(buf.join(''));
          buf.length = 0;
        } else if (block.test(el.tagName.toUpperCase())) {
          if (buf.length) {
            out.push(buf.join(''));
            buf.length = 0;
          }
          walk(el, buf);
          out.push(buf.join(''));
          buf.length = 0;
        } else walk(el, buf);
      }
    }
  };
  const buf: string[] = [];
  walk(body, buf);
  if (buf.length) out.push(buf.join(''));
  return cleanLines(out.map((l) => l.replace(/\s+/g, ' ')));
}

export function parseEpub(data: Uint8Array): EpubBook {
  const files = unzipSync(data);
  const get = (p: string) => files[p] || files[decodeURIComponent(p)];
  const container = get('META-INF/container.xml');
  if (!container) throw new Error('EPUB_INVALID');
  const parser = new DOMParser();
  const cdoc = parser.parseFromString(strFromU8(container), 'application/xml');
  const opfPath = cdoc.querySelector('rootfile')?.getAttribute('full-path') || '';
  const opfRaw = get(opfPath);
  if (!opfRaw) throw new Error('EPUB_INVALID');
  const opf = parser.parseFromString(strFromU8(opfRaw), 'application/xml');
  const meta = (tag: string) => opf.getElementsByTagName(tag)[0]?.textContent?.trim() || '';
  const title = meta('dc:title') || meta('title');
  const author = meta('dc:creator') || meta('creator');
  const descRaw = meta('dc:description') || meta('description');
  const intro = descRaw
    ? (parser.parseFromString(`<div>${descRaw.replace(/<\/?(p|br|div)[^>]*>/gi, '\n')}</div>`, 'text/html').body.textContent || '')
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean)
        .join('\n')
    : '';

  const manifest = new Map<string, { href: string; type: string; props: string }>();
  for (const it of Array.from(opf.getElementsByTagName('item'))) {
    manifest.set(it.getAttribute('id') || '', {
      href: resolve(opfPath, it.getAttribute('href') || ''),
      type: it.getAttribute('media-type') || '',
      props: it.getAttribute('properties') || '',
    });
  }
  // ảnh bìa
  let cover = '';
  const coverId = Array.from(opf.getElementsByTagName('meta')).find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
  const coverItem = [...manifest.values()].find((m) => m.props.includes('cover-image')) || (coverId ? manifest.get(coverId) : undefined);
  if (coverItem && get(coverItem.href)) {
    const bytes = get(coverItem.href);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    cover = `data:${coverItem.type || 'image/jpeg'};base64,${btoa(bin)}`;
  }
  // tiêu đề chương từ mục lục (nav / ncx)
  const titles = new Map<string, string>();
  const navItem = [...manifest.values()].find((m) => m.props.includes('nav'));
  if (navItem && get(navItem.href)) {
    const nav = parser.parseFromString(strFromU8(get(navItem.href)), 'application/xhtml+xml');
    for (const a of Array.from(nav.getElementsByTagName('a'))) {
      const href = a.getAttribute('href');
      if (href) titles.set(resolve(navItem.href, href), (a.textContent || '').trim());
    }
  }
  const ncxItem = [...manifest.values()].find((m) => m.type === 'application/x-dtbncx+xml');
  if (ncxItem && get(ncxItem.href)) {
    const ncx = parser.parseFromString(strFromU8(get(ncxItem.href)), 'application/xml');
    for (const np of Array.from(ncx.getElementsByTagName('navPoint'))) {
      const src = np.getElementsByTagName('content')[0]?.getAttribute('src');
      const label = np.getElementsByTagName('text')[0]?.textContent?.trim();
      if (src && label) {
        const k = resolve(ncxItem.href, src);
        if (!titles.has(k)) titles.set(k, label);
      }
    }
  }

  const chapters: EpubBook['chapters'] = [];
  for (const ref of Array.from(opf.getElementsByTagName('itemref'))) {
    const it = manifest.get(ref.getAttribute('idref') || '');
    if (!it || !/html|xml/.test(it.type)) continue;
    const raw = get(it.href);
    if (!raw) continue;
    const doc = parser.parseFromString(strFromU8(raw), 'application/xhtml+xml');
    let lines = textOf(doc);
    if (!lines.length) {
      const d2 = parser.parseFromString(strFromU8(raw), 'text/html');
      lines = textOf(d2);
    }
    if (!lines.length) continue;
    const t = titles.get(it.href) || doc.querySelector('h1,h2,h3,title')?.textContent?.trim() || '';
    if (lines[0] && t && lines[0].replace(/\s/g, '') === t.replace(/\s/g, '')) lines = lines.slice(1);
    if (!lines.length) continue;
    chapters.push({ title: t || lines[0].slice(0, 60), lines });
  }
  return { title, author, cover, intro, chapters };
}
