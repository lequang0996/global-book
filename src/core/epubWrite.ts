/** Tạo file EPUB 3 (kèm toc.ncx cho máy đọc cũ) từ danh sách chương. */
import { strToU8, zipSync, type Zippable } from 'fflate';

export interface EpubChapter {
  title: string;
  lines: string[]; // dòng đầu là tiêu đề chương
}
export interface EpubMeta {
  title: string;
  author: string;
  lang: string;
  intro?: string;
  cover?: string; // data URL (jpeg/png)
  id: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function dataUrlBytes(u: string): { bytes: Uint8Array; type: string; ext: string } | null {
  const m = /^data:(image\/(png|jpe?g|webp));base64,(.+)$/i.exec(u || '');
  if (!m) return null;
  const bin = atob(m[3]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ext = m[2].toLowerCase() === 'png' ? 'png' : m[2].toLowerCase() === 'webp' ? 'webp' : 'jpg';
  return { bytes, type: m[1].toLowerCase().replace('jpg', 'jpeg'), ext };
}

// mỗi chương bắt đầu trang mới (nhiều chương chung một file)
const CSS = `body{font-family:serif;line-height:1.7;margin:0 5%}h1{font-size:1.4em;text-align:center;margin:1.2em 0;page-break-before:always;break-before:page}h1:first-child{page-break-before:auto;break-before:auto}p{text-indent:1.5em;margin:0 0 .6em}.intro p{text-indent:0}`;
/**
 * Số chương mỗi file xhtml. Gộp chương giảm dung lượng ~24% (mỗi file trong zip có phần đầu riêng và được nén riêng:
 * 200 chương convert: 1 chương/file 1394 KB, 20 chương/file 1065 KB, cả truyện một file 1049 KB) mà file vẫn đủ nhỏ để
 * máy đọc sách lật trang nhanh.
 */
const PER_FILE = 20;

export function buildEpub(meta: EpubMeta, chapters: EpubChapter[]): Uint8Array {
  const files: Zippable = {};
  files['mimetype'] = [strToU8('application/epub+zip'), { level: 0 }];
  files['META-INF/container.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  files['OEBPS/style.css'] = strToU8(CSS);
  const page = (title: string, body: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${meta.lang}" xml:lang="${meta.lang}"><head><meta charset="UTF-8"/><title>${esc(title)}</title><link rel="stylesheet" href="style.css"/></head><body>${body}</body></html>`;

  const items: string[] = [];
  const spine: string[] = [];
  const cover = meta.cover ? dataUrlBytes(meta.cover) : null;
  if (cover) {
    files[`OEBPS/cover.${cover.ext}`] = [cover.bytes, { level: 0 }];
    items.push(`<item id="cover-img" href="cover.${cover.ext}" media-type="${cover.type}" properties="cover-image"/>`);
    files['OEBPS/cover.xhtml'] = strToU8(page(meta.title, `<div style="text-align:center"><img src="cover.${cover.ext}" alt="" style="max-width:100%;max-height:100%"/></div>`));
    items.push(`<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="cover"/>`);
  }
  const introHtml = (meta.intro || '').split(/\n+/).filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join('');
  files['OEBPS/title.xhtml'] = strToU8(
    page(meta.title, `<h1>${esc(meta.title)}</h1>${meta.author ? `<p style="text-align:center;text-indent:0">${esc(meta.author)}</p>` : ''}<div class="intro">${introHtml}</div>`),
  );
  items.push(`<item id="title" href="title.xhtml" media-type="application/xhtml+xml"/>`);
  spine.push(`<itemref idref="title"/>`);

  const nav: string[] = [];
  const ncx: string[] = [];
  for (let f = 0; f * PER_FILE < chapters.length; f++) {
    const part = `p${f + 1}`;
    const html: string[] = [];
    chapters.slice(f * PER_FILE, (f + 1) * PER_FILE).forEach((c, k) => {
      const i = f * PER_FILE + k;
      const [head, ...body] = c.lines;
      const name = esc(head || c.title);
      html.push(`<h1 id="c${i + 1}">${name}</h1>${body.map((l) => `<p>${esc(l)}</p>`).join('')}`);
      nav.push(`<li><a href="${part}.xhtml#c${i + 1}">${name}</a></li>`);
      ncx.push(`<navPoint id="n${i + 1}" playOrder="${i + 1}"><navLabel><text>${name}</text></navLabel><content src="${part}.xhtml#c${i + 1}"/></navPoint>`);
    });
    files[`OEBPS/${part}.xhtml`] = strToU8(page(meta.title, html.join('')));
    items.push(`<item id="${part}" href="${part}.xhtml" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="${part}"/>`);
  }
  files['OEBPS/nav.xhtml'] = strToU8(page(meta.title, `<nav epub:type="toc" id="toc"><h1>${esc(meta.title)}</h1><ol>${nav.join('')}</ol></nav>`));
  items.push(`<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`);
  files['OEBPS/toc.ncx'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${esc(meta.id)}"/></head><docTitle><text>${esc(meta.title)}</text></docTitle><navMap>${ncx.join('')}</navMap></ncx>`,
  );
  items.push(`<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`);
  items.push(`<item id="css" href="style.css" media-type="text/css"/>`);
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  files['OEBPS/content.opf'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${meta.lang}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">urn:uuid:${esc(meta.id)}</dc:identifier><dc:title>${esc(meta.title)}</dc:title><dc:creator>${esc(meta.author || 'Unknown')}</dc:creator><dc:language>${meta.lang}</dc:language>${meta.intro ? `<dc:description>${esc(meta.intro)}</dc:description>` : ''}<meta property="dcterms:modified">${modified}</meta>${cover ? '<meta name="cover" content="cover-img"/>' : ''}</metadata><manifest>${items.join('')}</manifest><spine toc="ncx">${spine.join('')}</spine></package>`,
  );
  return zipSync(files, { level: 6 }); // mức 9 không nhỏ hơn (đã đo) mà nén chậm hơn
}

/**
 * Ảnh bìa gọn cho EPUB: thu về tối đa 600×900 px, JPEG chất lượng 0.82 (máy đọc sách / điện thoại không cần lớn hơn);
 * chỉ dùng bản mới khi nhỏ hơn bản gốc. Lỗi (ảnh hỏng, không có canvas) thì giữ nguyên.
 */
export async function compactCover(dataUrl: string): Promise<string> {
  if (!dataUrl.startsWith('data:image/')) return dataUrl;
  try {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const k = Math.min(1, 600 / img.naturalWidth, 900 / img.naturalHeight);
    const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const g = cv.getContext('2d');
    if (!g) return dataUrl;
    g.fillStyle = '#fff'; // PNG trong suốt -> nền trắng (JPEG không có kênh alpha)
    g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    const out = cv.toDataURL('image/jpeg', 0.82);
    return out.length < dataUrl.length ? out : dataUrl;
  } catch {
    return dataUrl;
  }
}

export function bytesToBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
