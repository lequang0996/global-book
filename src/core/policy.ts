/**
 * Chính sách quyền riêng tư hiện ngay trong app (không mở trình duyệt): tải trang chính sách từ web, lấy phần đúng ngôn ngữ
 * (section#vi / section#en), làm sạch (chỉ giữ thẻ trình bày, bỏ script/style/thuộc tính), rồi lưu bản mã hoá trên máy
 * (AES-GCM qua `vault.seal`, kv `policy:v1`) để mở lại / không có mạng vẫn xem được.
 * Địa chỉ trang được niêm phong (XOR + base64) như địa chỉ proxy, không nằm dạng chữ thường trong mã nguồn.
 */
import { httpText } from './http';
import { kvGet, kvSet } from './db';
import { seal, unsealText } from './vault';

const SEALED_URL = '4V45ahEm92F5p2SbkZObKdiS+PIWfl0H.AhDmkRKhUT73nS8MSDNBocsAkfZgnud+Hwa8iA60GGbomTAdWzJP9d1ey7dllv87CAv9ik4=';
const KV = 'policy:v1';

/** Địa chỉ trang chính sách (giải niêm phong khi cần: mở trên trình duyệt nếu tải không được). */
export function policyUrl(): string {
  try {
    const [k, d] = SEALED_URL.split('.');
    const key = Uint8Array.from(atob(k), (c) => c.charCodeAt(0));
    const data = Uint8Array.from(atob(d), (c) => c.charCodeAt(0));
    for (let i = 0; i < data.length; i++) data[i] ^= key[(i * 7 + 3) % key.length];
    return new TextDecoder().decode(data);
  } catch {
    return '';
  }
}

export interface Policy {
  /** HTML đã làm sạch theo ngôn ngữ */
  vi: string;
  en: string;
  /** lúc tải về (ms) */
  at: number;
}

const KEEP = new Set(['H1', 'H2', 'H3', 'H4', 'P', 'UL', 'OL', 'LI', 'B', 'STRONG', 'I', 'EM', 'A', 'BR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'CODE', 'SMALL']);
const DROP = new Set(['SCRIPT', 'STYLE', 'NAV', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'INPUT', 'BUTTON', 'svg', 'SVG', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META']);

/** Chép nội dung sang tài liệu mới chỉ với các thẻ được phép; link chỉ giữ http(s)/mailto. */
function clean(src: Element, out: Document): DocumentFragment {
  const frag = out.createDocumentFragment();
  const walk = (node: Node, into: Node) => {
    for (const ch of Array.from(node.childNodes)) {
      if (ch.nodeType === 3) {
        into.appendChild(out.createTextNode(ch.textContent || ''));
      } else if (ch.nodeType === 1) {
        const el = ch as Element;
        const tag = el.tagName.toUpperCase();
        if (DROP.has(tag)) continue;
        if (!KEEP.has(tag)) {
          walk(el, into); // thẻ khác (div, section, span…): giữ chữ bên trong
          continue;
        }
        const ne = out.createElement(tag.toLowerCase());
        if (tag === 'A') {
          const href = (el.getAttribute('href') || '').trim();
          if (/^(https?:|mailto:)/i.test(href)) ne.setAttribute('href', href);
        }
        if ((tag === 'TD' || tag === 'TH') && el.getAttribute('colspan')) ne.setAttribute('colspan', String(parseInt(el.getAttribute('colspan')!, 10) || 1));
        walk(el, ne);
        into.appendChild(ne);
      }
    }
  };
  walk(src, frag);
  return frag;
}

function htmlOf(doc: Document, id: string): string {
  const sec = doc.getElementById(id) || doc.body;
  if (!sec) return '';
  const out = document.implementation.createHTMLDocument('');
  const box = out.createElement('div');
  box.appendChild(clean(sec, out));
  return box.innerHTML.trim();
}

/** Bản đã lưu trên máy (giải mã), null nếu chưa có / không giải mã được. */
export async function cachedPolicy(): Promise<Policy | null> {
  try {
    const raw = await kvGet<unknown>(KV, null);
    if (!raw) return null;
    const p = JSON.parse(await unsealText(raw)) as Policy;
    return p.vi || p.en ? p : null;
  } catch {
    return null;
  }
}

/** Tải bản mới từ web, làm sạch, lưu mã hoá. */
export async function fetchPolicy(): Promise<Policy> {
  const url = policyUrl();
  if (!url) throw new Error('no url');
  const html = await httpText(url, { timeoutMs: 20000 });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const p: Policy = { vi: htmlOf(doc, 'vi'), en: htmlOf(doc, 'en'), at: Date.now() };
  if (!p.vi && !p.en) throw new Error('empty');
  await kvSet(KV, await seal(JSON.stringify(p)));
  return p;
}
