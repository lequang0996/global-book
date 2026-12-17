/** Tiện ích văn bản: giải mã file, nhận diện ngôn ngữ, tách chương, chuẩn hoá tiêu đề "Chương X: Tiêu đề". */

export const CJK_RE = /[㐀-䶿一-鿿豈-﫿]/;
export const CJK_RE_G = /[㐀-䶿一-鿿豈-﫿]/g;
const VI_RE_G = /[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ]/gi;

// ---------------------------------------------------------------- số Hán
const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  壹: 1, 贰: 2, 叁: 3, 肆: 4, 伍: 5, 陆: 6, 柒: 7, 捌: 8, 玖: 9,
};
const CN_UNIT: Record<string, number> = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
const CN_BIG: Record<string, number> = { 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };
export const NUM_CLASS = '0-9０-９零〇一二三四五六七八九十百千万萬亿億两兩壹贰叁肆伍陆柒捌玖拾佰仟';

function asciiDigit(ch: string): string | null {
  if (ch in CN_DIGIT) return String(CN_DIGIT[ch]);
  if (ch >= '0' && ch <= '9') return ch;
  if (ch >= '０' && ch <= '９') return String.fromCharCode(ch.charCodeAt(0) - 0xff10 + 48);
  return null;
}

/** Chuyển số Hán / full-width sang số Ả Rập; không chuyển được thì giữ nguyên. */
export function cnToArabic(s: string, digitwise = false): string {
  const chars = [...s];
  if (chars.every((c) => (c >= '0' && c <= '9') || (c >= '０' && c <= '９'))) {
    return chars.map((c) => asciiDigit(c) ?? c).join('');
  }
  const hasUnit = chars.some((c) => c in CN_UNIT || c in CN_BIG);
  if (digitwise || !hasUnit) {
    const out = chars.map(asciiDigit);
    return out.every((o) => o !== null) ? out.join('') : s;
  }
  let total = 0, section = 0, number = 0;
  for (const c of chars) {
    if (c in CN_DIGIT || (c >= '0' && c <= '9')) number = Number(asciiDigit(c));
    else if (c in CN_UNIT) {
      section += (number || 1) * CN_UNIT[c];
      number = 0;
    } else if (c in CN_BIG) {
      section += number;
      total += (section || 1) * CN_BIG[c];
      section = number = 0;
    } else return s;
  }
  return String(total + section + number);
}

export function chapterNumberInt(num: string): number | null {
  if (!num) return null;
  const r = cnToArabic(num.trim());
  return /^\d+$/.test(r) ? parseInt(r, 10) : null;
}

// ---------------------------------------------------------------- giải mã file
export function decodeText(buf: ArrayBuffer | Uint8Array): string {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) return new TextDecoder('utf-8').decode(u8.subarray(3));
  if ((u8[0] === 0xff && u8[1] === 0xfe) || (u8[0] === 0xfe && u8[1] === 0xff)) {
    return new TextDecoder(u8[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(u8.subarray(2));
  }
  for (const enc of ['utf-8', 'gb18030', 'big5']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(u8);
    } catch {
      /* thử bảng mã tiếp theo */
    }
  }
  return new TextDecoder('utf-8').decode(u8);
}

/** 'zh' nếu phần lớn chữ là chữ Hán, ngược lại 'vi'. */
export function detectLanguage(text: string): 'zh' | 'vi' {
  const sample = text.slice(0, 20000);
  const cjk = (sample.match(CJK_RE_G) || []).length;
  const latin = (sample.match(/[A-Za-zÀ-ỹ]/g) || []).length;
  return cjk > 0 && cjk >= latin * 0.4 ? 'zh' : 'vi';
}

export function hasVietnamese(text: string): boolean {
  return (text.match(VI_RE_G) || []).length > 0;
}

// ---------------------------------------------------------------- tách chương
export interface ChapterPattern {
  name?: string;
  regex: string;
  enabled?: boolean;
}

export const DEFAULT_CHAPTER_PATTERNS: ChapterPattern[] = [
  { name: 'Chương X: X', regex: '^Chương\\s*(\\d+)\\s*[:：.\\-–—;；,，]*\\s*(.*)$' },
  { name: 'Thứ X chương: X', regex: '^Thứ\\s*(\\d+)\\s*chương\\s*[:：.\\-–—;；,，]*\\s*(.*)$' },
  { name: '第X章', regex: '^第\\s*([0-9零〇一二三四五六七八九十百千万萬两兩]+)\\s*[章节節回话話]\\s*[:：.、\\-–—]?\\s*(.*)$' },
  { name: 'Chapter X', regex: '^Chapter\\s*(\\d+)\\s*[:：.\\-–—]*\\s*(.*)$' },
];

export interface RawChapter {
  number: string;
  title: string;
  lines: string[];
}

const MAX_HEADING_LEN = 120;
const FALLBACK_PART_LINES = 1500;

/** Ký tự vô hình (khoảng trắng không độ rộng, BOM, gạch nối mềm…) và các loại khoảng trắng đặc biệt. */
const INVISIBLE = /[\u200b-\u200d\u2060-\u2064\ufeff\u00ad\u180e]/g;
const ODD_SPACE = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g;

/**
 * Mỗi đoạn một dòng, các đoạn cách nhau đúng một dòng khi hiển thị: bỏ ký tự vô hình, đổi khoảng trắng đặc biệt
 * thành dấu cách, cắt hai đầu, bỏ dòng trống (nhiều dòng trống liền nhau giữa hai đoạn chỉ còn một khoảng cách).
 */
export function cleanLines(lines: string[]): string[] {
  const out: string[] = [];
  for (let l of lines) {
    l = l.replace(INVISIBLE, '').replace(ODD_SPACE, ' ').trim();
    if (l) out.push(l);
  }
  return out;
}

/**
 * Tiền tố quyển / tập trước số chương ("第一卷 第3章 …", "卷二 12.…", "Quyển 2 Chương 5"): bỏ đi rồi mới đọc số chương.
 */
const VOL_PREFIX =
  /^(?:第\s*[0-9０-９零〇一二三四五六七八九十百千万萬两兩]+\s*[卷部集篇]|卷\s*[0-9０-９零〇一二三四五六七八九十百千万萬两兩]+|(?:quyển|tập|volume|vol\.?|book)\s*\d+)(?:\s*[㐀-鿿]{1,20}(?=\s))?\s*[:：、.\-–—]*\s+/i;
export const stripVolume = (s: string) => {
  const r = s.replace(VOL_PREFIX, '');
  return r !== s && r.trim() ? r.trim() : s;
};
/** Số Ả Rập đứng đầu + dấu ngăn ("1.齊彧", "12、聚首", "3 - 標題"): chỉ dùng cho mục lục trang nguồn / dòng đầu nội dung. */
export const LEAD_NUM = /^\s*([0-9０-９]{1,5})\s*[.．、:：\-–—_)）]\s*(.+)$/;
export const halfDigits = (s: string) => s.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));

/** Chương thông báo của tác giả (cảm tạ, xin nghỉ, lên kệ, sách mới…): không đánh số, không biên tập. */
const NOTICE =
  /感言|請假|请假|公告|通知|說明|说明|上架|單章|单章|新書|新书|推薦|推荐|月票|求票|致謝|致谢|聲明|声明|作者的話|作者的话|作者有話|作者有话|休息|斷更|断更|lời cảm tạ|thông báo|xin nghỉ|cảm nghĩ/i;
/** Ghi chú của tác giả ở cuối tên chương: "（4.1K字-求訂閱）", "(感謝盟主xx！)", "【求月票】". */
const AUTHOR_NOTE = /\s*[（(【\[][^）)】\]]*(?:字|求|感謝|感谢|月票|訂閱|订阅|加更|盟主|打賞|打赏)[^）)】\]]*[）)】\]]\s*$/;
export const cleanTocTitle = (title: string) => {
  const s = (title || '').replace(AUTHOR_NOTE, '').trim();
  return s || (title || '').trim();
};
export const isNoticeTitle = (title: string) => NOTICE.test(cleanTocTitle(title));
/** Chương phụ có nội dung truyện nhưng không mang số (mở đầu, ngoại truyện, vĩ thanh…): biên tập được, không đánh số theo vị trí. */
const SIDE = /^(?:序|楔子|引子|番外|外傳|外传|尾聲|尾声|後記|后记|終章|终章|大結局|大结局|prologue|epilogue|extra|side story)/i;
export const isSideTitle = (title: string) => SIDE.test((title || '').trim());
/** Chương được biên tập khi người dùng bấm (Tải xuống / Biên tập cả truyện / Dịch cả truyện): mọi chương trừ thông báo. */
export const userEditable = (c: { number: string; title: string }) => !!c.number || !isNoticeTitle(c.title);

/**
 * Nguồn hay lặp tiêu đề ở đầu nội dung chương ("第1章 齊彧", "1.齊彧", "Chương 1", hoặc chỉ tên chương): bỏ tối đa 2 dòng đầu
 * trùng số chương / trùng tên chương, để mọi tab (Convert, biên tập, dịch, EPUB) chỉ còn một tiêu đề chuẩn "Chương X: Tên".
 */
export function dropRepeatHeading(body: string[], num: string, title: string): string[] {
  const n = chapterNumberInt(num);
  const norm = (x: string) => x.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
  const tt = norm(title || '');
  let i = 0;
  let seen = 0;
  while (i < body.length && seen < 2) {
    const l = (body[i] || '').trim();
    if (!l) {
      i++; // dòng trống trước tiêu đề lặp
      continue;
    }
    seen++;
    if (l.length > 80) {
      while (i > 0 && (body[i - 1] || '').trim() === '') i--;
      break;
    }
    const h = parseHeading(l);
    const lead = l.length <= 40 ? LEAD_NUM.exec(l) : null;
    const ln = h ? h.num : lead ? chapterNumberInt(halfDigits(lead[1])) : null;
    // chỉ trùng tên (không có số): dòng không được kết thúc như một câu ("兇殺！" là nội dung)
    const sameTitle = tt.length >= 2 && norm(l) === tt && !/[。！？!?…」”"']$/.test(l);
    if (!((n !== null && ln === n) || sameTitle)) {
      while (i > 0 && (body[i - 1] || '').trim() === '') i--; // chỉ bỏ các dòng tiêu đề lặp phía trước
      break;
    }
    i++;
  }
  if (i) while (i < body.length && !(body[i] || '').trim()) i++;
  return i ? body.slice(i) : body;
}

export class ChapterSplitter {
  private patterns: RegExp[] = [];
  constructor(patterns: ChapterPattern[] = DEFAULT_CHAPTER_PATTERNS) {
    for (const p of patterns) {
      if (p.enabled === false) continue;
      try {
        this.patterns.push(new RegExp(p.regex, 'i'));
      } catch {
        /* bỏ mẫu lỗi */
      }
    }
    if (!this.patterns.length) this.patterns = DEFAULT_CHAPTER_PATTERNS.map((p) => new RegExp(p.regex, 'i'));
  }

  matchHeading(line: string): [string, string] | null {
    const s0 = line.replace(/^﻿/, '').replace(/　/g, ' ').trim();
    if (!s0 || s0.length > MAX_HEADING_LEN) return null;
    // thử nguyên dòng, rồi bỏ tiền tố quyển ("第一卷 第3章 …")
    for (const s of [s0, stripVolume(s0)]) {
      for (const rx of this.patterns) {
        const m = rx.exec(s);
        if (m) return [m[1] || '', (m[2] || '').trim()];
      }
      if (s === stripVolume(s0) && s === s0) break;
    }
    return null;
  }

  split(text: string, fallbackTitle = 'Toàn văn'): RawChapter[] {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const chapters: RawChapter[] = [];
    let cur: RawChapter | null = null;
    const preface: string[] = [];
    for (const line of lines) {
      const h = this.matchHeading(line);
      if (h) {
        if (
          cur &&
          !cur.lines.some((l) => l.trim()) &&
          (chapterNumberInt(cur.number) === chapterNumberInt(h[0]) || (h[1] && h[1] === cur.title))
        ) {
          if (!cur.title && h[1]) cur.title = h[1];
          continue;
        }
        cur = { number: h[0], title: h[1], lines: [] };
        chapters.push(cur);
        continue;
      }
      (cur ? cur.lines : preface).push(line);
    }
    if (!chapters.length) {
      const body = cleanLines(lines);
      if (body.length <= FALLBACK_PART_LINES) return [{ number: '', title: fallbackTitle, lines: body }];
      const parts: RawChapter[] = [];
      for (let i = 0; i < body.length; i += FALLBACK_PART_LINES) {
        parts.push({ number: String(i / FALLBACK_PART_LINES + 1), title: '', lines: body.slice(i, i + FALLBACK_PART_LINES) });
      }
      return parts;
    }
    for (const c of chapters) c.lines = cleanLines(c.lines);
    let res = chapters.filter((c) => c.lines.length);
    if (!res.length) res = chapters;
    if (preface.some((l) => l.trim())) {
      const zh = detectLanguage(text) === 'zh';
      res.unshift({ number: '0', title: zh ? '序' : 'Mở đầu', lines: cleanLines(preface) });
    }
    return res;
  }
}

// ---------------------------------------------------------------- chuẩn hoá tiêu đề
/**
 * Mọi biến thể tiêu đề -> "Chương X: Tiêu đề" (hoặc "Chương X" nếu không có tiêu đề).
 * Bắt được: "Chương 12; abc", "Chương 12:: abc", "chương 12 abc", "Thứ 12 chương: abc",
 * "Chương thứ 12 - abc", "第十二章 abc", "Chapter 12. abc", "Đệ 12 chương abc", "Chương mười hai"? (không).
 */
const HEADING_RES: RegExp[] = [
  /^(?:chương|chuong)\s*(?:thứ\s*)?([0-9]+|[零〇一二三四五六七八九十百千万萬两兩]+)\s*(?:chương)?\s*[:：;；.,，、\-–—_|·~]*\s*(.*)$/i,
  /^(?:thứ|đệ)\s*([0-9]+|[零〇一二三四五六七八九十百千万萬两兩]+)\s*(?:chương|hồi|tiết)\s*[:：;；.,，、\-–—_|·~]*\s*(.*)$/i,
  /^第\s*([0-9０-９零〇一二三四五六七八九十百千万萬两兩]+)\s*[章节節回话話]\s*[:：;；.,，、\-–—_|·~]*\s*(.*)$/,
  /^(?:chapter|ch\.?)\s*([0-9]+)\s*[:：;；.,，、\-–—_|·~]*\s*(.*)$/i,
];

export function parseHeading(line: string): { num: number; title: string } | null {
  const s = stripVolume((line || '').replace(/　/g, ' ').replace(/\s+/g, ' ').trim());
  if (!s || s.length > 160) return null;
  for (const rx of HEADING_RES) {
    const m = rx.exec(s);
    if (m) {
      const n = chapterNumberInt(m[1]);
      if (n === null) continue;
      let title = (m[2] || '').trim().replace(/^[:：;；.,，、\-–—_|·~\s]+/, '').trim();
      title = title.replace(/^["“'‘]+|["”'’]+$/g, '').trim();
      return { num: n, title };
    }
  }
  return null;
}

export function formatHeading(num: number | string, title: string): string {
  const n = typeof num === 'number' ? String(num) : String(chapterNumberInt(num) ?? num);
  const t = (title || '').trim();
  if (n && t) return `Chương ${n}: ${capFirst(t)}`;
  if (n) return `Chương ${n}`;
  return capFirst(t);
}

/** Chuẩn hoá dòng tiêu đề; nếu dòng không phải tiêu đề thì trả nguyên văn. */
export function normalizeHeading(line: string, fallbackNum?: string): string {
  const h = parseHeading(line);
  if (h) return formatHeading(h.num, h.title);
  if (fallbackNum && chapterNumberInt(fallbackNum) !== null) return formatHeading(fallbackNum, line);
  return line;
}

/** Đảm bảo dòng đầu tiên của chương là "Chương X: Tiêu đề". */
export function ensureHeading(lines: string[], num: string, title: string): string[] {
  const out = [...lines];
  if (out.length && parseHeading(out[0])) {
    out[0] = normalizeHeading(out[0]);
    return out;
  }
  const n = chapterNumberInt(num);
  if (n === null && !title) return out;
  out.unshift(formatHeading(n ?? num, title));
  return out;
}

export function capFirst(s: string): string {
  if (!s) return s;
  const i = s.search(/\p{L}/u);
  if (i < 0) return s;
  return s.slice(0, i) + s[i].toLocaleUpperCase('vi') + s.slice(i + 1);
}

export function safeName(name: string, max = 120): string {
  let n = name.trim().replace(/\s*[:：]\s*/g, ' - ');
  n = n.replace(/[\\/*?"<>|\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').replace(/^[ .]+|[ .]+$/g, '');
  return (n || 'untitled').slice(0, max).replace(/[ .]+$/, '');
}

export function asciiSlug(text: string): string {
  return text
    .normalize('NFD')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/\p{M}/gu, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Phạm vi chương: '' = tất cả, '1-20,30' ... -> tập chỉ số (số chương 1-based theo thứ tự). */
export function parseRange(spec: string, max: number): number[] {
  const s = spec.trim();
  if (!s) return Array.from({ length: max }, (_, i) => i);
  const set = new Set<number>();
  for (const part of s.split(/[,;\s]+/)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) continue;
    const a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
    for (let i = Math.min(a, b); i <= Math.max(a, b) && i <= max; i++) if (i >= 1) set.add(i - 1);
  }
  return [...set].sort((x, y) => x - y);
}
