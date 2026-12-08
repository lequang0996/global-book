/**
 * Xoá rác (regex) + Cụm từ thay thế + Cụm ngoại lệ + Viết hoa đầu câu.
 *
 * tu_cum_thay_the.json:
 *   word          find -> replace (nhận cả dạng viết hoa chữ đầu)
 *   han_fix       chữ Hán còn sót đứng sau một từ (prefix) -> thay cả cụm
 *   han_catchall  chữ Hán còn sót bất kỳ -> replace
 *   bracket       ngoặc/dấu lạ -> ký tự chuẩn
 *   pronoun       đại từ sai (tao, mày) -> ta, ngươi (trừ cụm trong cum_ngoai_le.json)
 * Sau khi thay: chữ đầu dòng và chữ ngay sau dấu kết câu (. ! ?) luôn được viết hoa.
 */
import type { AppConfig, JunkPattern } from './config';

const PL = '', PR = '';
const isVietLetter = (ch: string) => /\p{L}/u.test(ch) && !/[㐀-鿿豈-﫿]/.test(ch);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function wb(text: string): string {
  let pat = esc(text);
  if (text && isVietLetter(text[0])) pat = '(?<!\\p{L})' + pat;
  if (text && isVietLetter(text[text.length - 1])) pat = pat + '(?!\\p{L})';
  return pat;
}

function matchCase(sample: string, repl: string): string {
  if (sample && repl && sample[0] !== sample[0].toLowerCase()) return repl[0].toLocaleUpperCase('vi') + repl.slice(1);
  return repl;
}

/** Python regex -> JS: bỏ cờ nội tuyến không hỗ trợ, đổi (?P<name>) -> (?<name>). */
function pyToJs(rx: string): string {
  return rx.replace(/\(\?P<(\w+)>/g, '(?<$1>').replace(/\(\?P=(\w+)\)/g, '\\k<$1>').replace(/\\Z/g, '$').replace(/\\A/g, '^');
}

export function compileJunk(p: JunkPattern): [RegExp, string] | null {
  const rx = String(p.regex || p.pattern || '');
  if (!rx || p.enabled === false) return null;
  let flags = 'gu';
  for (const ch of String(p.flags || '').toLowerCase()) if ('ims'.includes(ch) && !flags.includes(ch)) flags += ch;
  for (const f of [flags, flags.replace('u', '')]) {
    try {
      return [new RegExp(pyToJs(rx), f), String(p.replace || '')];
    } catch {
      /* thử lại không có cờ u */
    }
  }
  return null;
}

export class JunkCleaner {
  private patterns: [RegExp, string][] = [];
  private strip: RegExp | null = null;
  constructor(cfg: Pick<AppConfig, 'junk' | 'stripLines'>) {
    for (const p of cfg.junk) {
      const c = compileJunk(p);
      if (c) this.patterns.push(c);
    }
    const s = cfg.stripLines.filter(Boolean).map(esc);
    if (s.length) this.strip = new RegExp(s.join('|'));
  }
  cleanLine(l: string): string {
    for (const [rx, rep] of this.patterns) {
      rx.lastIndex = 0;
      l = l.replace(rx, rep);
    }
    return l;
  }
  apply(lines: string[], stripWeb = false): string[] {
    const out: string[] = [];
    for (const l of lines) {
      if (!l.trim()) continue;
      if (stripWeb && this.strip && this.strip.test(l)) continue;
      const c = this.cleanLine(l);
      if (c.trim()) out.push(c === l ? l : c.trim());
    }
    return out;
  }
}

/** Emoji/ký hiệu mà trang nguồn chèn ngẫu nhiên vào chữ rác (vd. s🍭to9.com, st🎤o9.com). */
const EMOJI_RX = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}\u{FFFD}]/u;
const EMOJI_ANY = String.raw`[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}\u{FFFD}]*`;
const ASCII_RX = /^[!-~]$/;

/**
 * Mẫu xoá cho đoạn rác được bôi đen: bỏ qua emoji chèn vào và cho phép emoji ở bất kỳ vị trí nào giữa các ký tự ASCII
 * (cùng một dòng quảng cáo ở chương khác có emoji khác / vị trí khác), không phân biệt hoa thường.
 */
export function junkPatternFor(text: string): JunkPattern {
  const t = text.trim();
  const chars = [...t].filter((c) => !EMOJI_RX.test(c));
  let pattern = '';
  chars.forEach((c, i) => {
    if (i && ASCII_RX.test(c) && ASCII_RX.test(chars[i - 1])) pattern += EMOJI_ANY;
    pattern += esc(c);
  });
  const fuzzy = chars.length !== [...t].length || chars.some((c) => /[A-Za-z]/.test(c));
  return { pattern: fuzzy ? pattern : esc(t), replace: '', flags: fuzzy ? 'i' : '', note: t.slice(0, 80), enabled: true };
}

export class PostProcessor {
  private words: [RegExp, string][] = [];
  private hanFix: [RegExp, string][] = [];
  private catchall: [string, string][] = [];
  private brackets: [string, string][] = [];
  private pronouns: [string, string][] = [];
  private excRx: RegExp | null = null;
  private pronRx: RegExp | null = null;

  constructor(cfg: Pick<AppConfig, 'replacements' | 'exceptions'>) {
    const entries = cfg.replacements.filter((e) => e.enabled !== false);
    const words = entries.filter((e) => e.kind === 'word' && e.find).sort((a, b) => b.find!.length - a.find!.length);
    const wordSet = new Set(words.map((w) => w.find));
    for (const e of words) {
      const find = e.find!, rep = e.replace ?? '';
      try {
        this.words.push([new RegExp(wb(find), 'gu'), rep]);
        const f0 = find[0];
        if (f0 === f0.toLowerCase() && f0 !== f0.toUpperCase()) {
          const cap = f0.toLocaleUpperCase('vi') + find.slice(1);
          if (!wordSet.has(cap)) this.words.push([new RegExp(wb(cap), 'gu'), matchCase(cap, rep)]);
        }
      } catch {
        /* bỏ mục lỗi */
      }
    }
    for (const e of entries) {
      if (e.kind === 'han_fix') {
        const prefix = (e.prefix || '').replace(/\\\\/g, '\\');
        const han = (e.han || '').replace(/\\\\/g, '\\');
        if (!han) continue;
        const hanPat = han.includes('\\') ? han : esc(han);
        try {
          this.hanFix.push([new RegExp(`(?<!\\p{L})(?:${pyToJs(prefix)})\\s*${hanPat}`, 'gu'), e.replace ?? '']);
        } catch {
          /* bỏ */
        }
      } else if (e.kind === 'han_catchall' && e.han) this.catchall.push([e.han, e.replace ?? '']);
      else if (e.kind === 'bracket' && e.find) this.brackets.push([e.find, e.replace ?? '']);
      else if (e.kind === 'pronoun' && e.find) this.pronouns.push([e.find, e.replace ?? '']);
    }
    this.catchall.sort((a, b) => b[0].length - a[0].length);
    const phrases = [...new Set(cfg.exceptions.filter((e) => e.enabled !== false && e.phrase).map((e) => e.phrase))].sort(
      (a, b) => b.length - a.length,
    );
    if (phrases.length) {
      try {
        this.excRx = new RegExp(phrases.map(wb).join('|'), 'giu');
      } catch {
        this.excRx = null;
      }
    }
    if (this.pronouns.length) {
      const alt = this.pronouns.map(([f]) => esc(f)).join('|');
      this.pronRx = new RegExp(`(?<!\\p{L})(${alt})(?!\\p{L})`, 'giu');
    }
  }

  /** Áp tu_cum_thay_the; các cụm trong cum_ngoai_le được giữ nguyên (che lại trước khi thay, trả về sau). */
  apply(text: string): string {
    let t = text.normalize('NFC');
    const saved: string[] = [];
    if (this.excRx) t = t.replace(this.excRx, (m) => `${PL}${saved.push(m) - 1}${PR}`);
    for (const [rx, rep] of this.words) t = t.replace(rx, () => rep);
    for (const [rx, rep] of this.hanFix) t = t.replace(rx, (m) => matchCase(m, rep));
    for (const [han, rep] of this.catchall) if (t.includes(han)) t = replaceHan(t, han, rep);
    for (const [k, v] of this.brackets) t = t.split(k).join(v);
    t = this.fixPronouns(t);
    if (saved.length) t = t.replace(new RegExp(`${PL}(\\d+)${PR}`, 'g'), (_m, d) => saved[+d]);
    return capitalizeSentences(t.replace(/[ \t]{2,}/g, ' ').trim());
  }

  private fixPronouns(text: string): string {
    if (!this.pronRx) return text;
    const table = new Map(this.pronouns.map(([f, r]) => [f.toLowerCase(), r]));
    return text.replace(this.pronRx, (_m, g: string) => matchCase(g, table.get(g.toLowerCase()) ?? g));
  }

  applyLines(lines: string[]): string[] {
    return lines.map((l) => (l.trim() ? this.apply(l) : l));
  }
}

function replaceHan(text: string, han: string, rep: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const j = text.indexOf(han, i);
    if (j < 0) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, j);
    if (out && isVietLetter(out[out.length - 1])) out += ' ';
    out += rep;
    const end = j + han.length;
    if (end < text.length && isVietLetter(text[end])) out += ' ';
    i = end;
  }
  return out;
}

/**
 * Viết hoa chữ cái đầu dòng (bỏ qua ngoặc/nháy mở đầu) và chữ cái đầu tiên sau dấu kết câu . ! ?
 * (dấu "..." / "…" không tính là kết câu vì truyện hay dùng giữa câu).
 */
export function capitalizeSentences(line: string): string {
  if (!line) return line;
  const chars = [...line];
  let capNext = true;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (/\p{L}/u.test(ch)) {
      if (capNext) {
        chars[i] = ch.toLocaleUpperCase('vi');
        capNext = false;
      }
      continue;
    }
    if (/\p{N}/u.test(ch)) {
      capNext = false;
      continue;
    }
    if (ch === '!' || ch === '?') {
      // "Đi thôi!" hắn nói -> lời dẫn sau ngoặc kép đóng giữ chữ thường
      let j = i + 1;
      while (chars[j] === '!' || chars[j] === '?') j++;
      capNext = !/["”’»」』]/.test(chars[j] || '');
    } else if (ch === ':') {
      // lời thoại sau dấu hai chấm: Hắn nói: "Đi thôi"
      let j = i + 1;
      while (chars[j] === ' ') j++;
      if (/["“‘«「『]/.test(chars[j] || '')) capNext = true;
    } else if (ch === '.') {
      const prev = chars[i - 1], next = chars[i + 1];
      const ellipsis = prev === '.' || next === '.';
      const decimal = /\p{N}/u.test(prev || '') && /\p{N}/u.test(next || '');
      if (!ellipsis && !decimal) capNext = true;
    }
  }
  return chars.join('');
}

/** Tên riêng để giữ chữ hoa: mẫu khớp (không phân biệt hoa/thường, tên dài khớp trước) + dạng đúng theo từ điển. */
export interface NamesMatcher {
  rx: RegExp;
  canon: Map<string, string>;
}
export function namesPattern(names: Iterable<string>): NamesMatcher | null {
  const list = [...new Set([...names].map((n) => n.trim().normalize('NFC')).filter((n) => n && /\p{Lu}/u.test(n)))].sort((a, b) => b.length - a.length);
  if (!list.length) return null;
  try {
    const canon = new Map<string, string>();
    for (const n of list) if (!canon.has(n.toLocaleLowerCase('vi'))) canon.set(n.toLocaleLowerCase('vi'), n);
    return { rx: new RegExp(list.map(wb).join('|'), 'giu'), canon };
  } catch {
    return null;
  }
}

export function fixCase(line: string, names: NamesMatcher | null): string {
  if (!line.trim()) return line;
  const saved: string[] = [];
  let t = line.normalize('NFC');
  if (names) {
    // khớp tên: giữ/khôi phục dạng đúng của từ điển; cụm viết thường hoàn toàn (vd. "thông minh") không phải tên -> bỏ qua
    t = t.replace(names.rx, (m) => (/\p{Lu}/u.test(m) ? `${PL}${saved.push(names.canon.get(m.toLocaleLowerCase('vi')) || m) - 1}${PR}` : m));
  }
  t = t.replace(/\p{L}+/gu, (w) => (w.length > 1 && w === w.toLocaleUpperCase('vi') && w !== w.toLocaleLowerCase('vi') ? w : w.toLocaleLowerCase('vi')));
  if (saved.length) t = t.replace(new RegExp(`${PL}(\\d+)${PR}`, 'g'), (_m, d) => saved[+d]);
  return capitalizeSentences(t);
}
