/** API trình duyệt mà adapter cần, cho QuickJS: URL / URLSearchParams (core-js), DOMParser (linkedom), console. */
import './atob';
import 'core-js/actual/url';
import 'core-js/actual/url-search-params';
import { DOMParser } from 'linkedom/worker';
import { host } from './host';

const g = globalThis as any;
/**
 * linkedom dựng sai khi chuỗi chỉ là một đoạn HTML (không có <html>): phần tử đầu thành documentElement, body rỗng.
 * Trình duyệt luôn bọc html/head/body, adapter dựa vào điều đó (parseHtml('<div id="content">…</div>').body…): bọc như trình duyệt.
 */
class GbDOMParser extends DOMParser {
  parseFromString(html: string, type: string) {
    const s = String(html || '');
    let doc = /<html[\s>]/i.test(s) ? s : `<!DOCTYPE html><html><head></head><body>${s}</body></html>`;
    // trang cũ không có <body> (piaotia): trình duyệt tự mở body sau </head>
    // (không có cả </head>: phần đầu kéo dài tới thẻ nội dung đầu tiên)
    if (!/<body[\s>]/i.test(doc)) {
      if (/<\/head>/i.test(doc)) doc = doc.replace(/<\/head>/i, '</head><body>');
      else {
        const m = /<(?:div|table|p|h[1-6]|center|br|a|span|ul|ol|form|font|img|section|article|main|header|nav)[\s>/]/i.exec(doc);
        doc = m ? `${doc.slice(0, m.index)}</head><body>${doc.slice(m.index)}` : doc.replace(/<html[^>]*>/i, (x) => x + '<head></head><body>');
      }
    }
    return super.parseFromString(doc, type as any);
  }
}
// trong trình duyệt (kiểm thử so sánh) giữ DOMParser thật
if (typeof g.DOMParser === 'undefined') g.DOMParser = GbDOMParser;
const log = (...a: unknown[]) => host.log(a.map(String).join(' '));
if (typeof g.console === 'undefined') g.console = { log, warn: log, error: log, info: log, debug: log };
