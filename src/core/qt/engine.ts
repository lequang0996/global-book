/**
 * Engine dịch thô (Quick Translate / VietPhrase), chuyển từ bản Python tham khảo.
 *
 * Thứ tự cho mỗi đoạn:
 *  1. Rule (ngày tháng, số, đơn vị, mẫu <pn> ...).
 *  2. Khớp cụm dài nhất (≤ 20 ký tự): Tên riêng của truyện > Names > Pronouns > VietPhrase.
 *  3. Không có cụm -> Phiên âm từng chữ; không có nữa -> giữ nguyên ký tự.
 * Kết quả giữ ánh xạ token (vị trí bản dịch <-> nguyên văn) để giao diện tra/sửa từ khi chạm vào chữ.
 */
import { Converter } from 'opencc-js/t2cn';
import { idioms, insideIdiom } from '../idioms';
import { cnToArabic, NUM_CLASS } from '../text';
import { dictStore, firstMeaning, splitEntry, LEX_CHARS } from './dict';
import type { StoryName } from '../db';
import { reorderLine } from './reorder';

const LEX_RUN = new RegExp(`[${LEX_CHARS}·・]+`, 'g');
const LEX_ONE = new RegExp(`[${LEX_CHARS}·・]`);
const ALNUM_RE = /[0-9A-Za-z０-９Ａ-Ｚａ-ｚ]+(?:[.][0-9０-９]+)*/y;

export const isLex = (ch: string) => LEX_ONE.test(ch);

type Cls = 'word' | 'open' | 'close' | 'mid';
export type Kind = 'story' | 'name' | 'pronoun' | 'vp' | 'phienam' | 'rule' | 'punct' | 'raw';

const PUNCT: Record<string, [string, Cls]> = {
  '，': [',', 'close'], '、': [',', 'close'], '。': ['.', 'close'], '！': ['!', 'close'],
  '？': ['?', 'close'], '；': [';', 'close'], '：': [':', 'close'],
  ',': [',', 'close'], '.': ['.', 'close'], '!': ['!', 'close'], '?': ['?', 'close'],
  ';': [';', 'close'], ':': [':', 'close'],
  '“': ['"', 'open'], '”': ['"', 'close'], '‘': ["'", 'open'], '’': ["'", 'close'],
  '「': ['"', 'open'], '」': ['"', 'close'], '『': ['"', 'open'], '』': ['"', 'close'],
  '《': ['"', 'open'], '》': ['"', 'close'], '〈': ['"', 'open'], '〉': ['"', 'close'],
  '（': ['(', 'open'], '）': [')', 'close'], '(': ['(', 'open'], ')': [')', 'close'],
  '【': ['[', 'open'], '】': [']', 'close'], '[': ['[', 'open'], ']': [']', 'close'],
  '—': ['—', 'mid'], '－': ['-', 'mid'], '～': ['~', 'close'],
};
const ELLIPSIS = '…⋯';

// ---------------------------------------------------------------- Rule
const TAG_RE = /<(n|y|w|vp|pn|ne\|pn\|vp|ne\|pn|ne|L)(?::(\d+)(?:-(\d+))?)?>/y;
const WORD_CLASS = `${LEX_CHARS}A-Za-z0-9·`;

interface Rule {
  lhs: string;
  rhs: string;
  literal: string | null;
  tags: string[];
  rx: RegExp | null;
  bad: boolean;
}

function lhsToRegex(lhs: string, escapeBrackets: boolean): [string, string[]] {
  const out: string[] = [];
  const tags: string[] = [];
  let i = 0;
  const n = lhs.length;
  while (i < n) {
    const ch = lhs[i];
    if (ch === '<') {
      TAG_RE.lastIndex = i;
      const m = TAG_RE.exec(lhs);
      if (m) {
        const kind = m[1];
        const a = m[2] ? parseInt(m[2], 10) : 1;
        const b = m[3] ? parseInt(m[3], 10) : m[2] ? a : 30;
        const cls = kind === 'n' || kind === 'y' ? NUM_CLASS : WORD_CLASS;
        out.push(`(?<t${tags.length}>[${cls}]{${a},${b}})`);
        tags.push(kind);
        i = TAG_RE.lastIndex;
        continue;
      }
    }
    if (ch === '\\') {
      out.push(lhs.slice(i, i + 2));
      i += 2;
      continue;
    }
    if (ch === '(' && !lhs.startsWith('(?', i)) out.push('(?:');
    else if (ch === ' ') out.push('\\s*');
    else if (ch === '.') out.push('\\.');
    else if (escapeBrackets && (ch === '[' || ch === ']')) out.push('\\' + ch);
    else out.push(ch);
    i++;
  }
  return [out.join(''), tags];
}

function ruleLiteral(lhs: string): string | null {
  let s = lhs.replace(/<(n|y|w|vp|pn|ne\|pn\|vp|ne\|pn|ne|L)(?::(\d+)(?:-(\d+))?)?>/g, '\x00');
  s = s.replace(/\\./g, '\x00');
  let depth = 0, topPipe = false;
  const buf: string[] = [];
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      if (ch === '|') topPipe = true;
      buf.push(ch);
    }
  }
  if (topPipe) return null;
  const flat = buf.join('');
  let best = '';
  for (const m of flat.matchAll(/[^\x00\s.[\]{}()|?*+^$<>]+(?:[?*+{])?/g)) {
    let seg = m[0];
    if ('?*+{'.includes(seg[seg.length - 1])) seg = seg.slice(0, -2);
    if (seg.length > best.length) best = seg;
  }
  return best || null;
}

function compileRule(r: Rule) {
  if (r.rx || r.bad) return;
  for (const esc of [false, true]) {
    try {
      const [pat, tags] = lhsToRegex(r.lhs, esc);
      r.rx = new RegExp(pat, 'g');
      r.tags = tags;
      return;
    } catch {
      /* thử lại với ngoặc vuông được escape */
    }
  }
  r.bad = true;
}

class RuleSet {
  byLiteral = new Map<string, Rule[]>();
  noLiteral: Rule[] = [];
  constructor(lines: string[]) {
    for (const line of lines) {
      const kv = splitEntry(line);
      if (!kv) continue;
      const r: Rule = { lhs: kv[0], rhs: kv[1], literal: ruleLiteral(kv[0]), tags: [], rx: null, bad: false };
      if (r.literal) {
        const arr = this.byLiteral.get(r.literal);
        if (arr) arr.push(r);
        else this.byLiteral.set(r.literal, [r]);
      } else this.noLiteral.push(r);
    }
  }
  activeFor(text: string): Rule[] {
    const act: Rule[] = [];
    for (const [lit, rs] of this.byLiteral) if (text.includes(lit)) act.push(...rs);
    act.push(...this.noLiteral);
    return act;
  }
}

// ---------------------------------------------------------------- kết quả
export interface Token {
  os: number; // vị trí trong bản dịch
  oe: number;
  ss: number; // vị trí trong nguyên văn
  se: number;
  kind: Kind;
}
export interface LineResult {
  src: string;
  text: string;
  tokens: Token[];
}

type RawTok = [number, number, string, Kind, Cls];

/** Chỉ cần tra (get): bảng chung tra thẳng trong khối từ điển theo chữ đầu, không chép ra Map mới (đo trên Redmi: chép mỗi lần
 *  convert chiếm ~40% CPU của JS khi biên tập nền, làm HyperOS giết WebView khi tắt màn hình). */
interface Look {
  get(k: string): string | undefined;
}
interface Lex {
  story: Look;
  /** VP riêng của máy (từ người dùng sửa trong trình đọc): ưu tiên cùng tầng với tên riêng của truyện */
  vpUser: Look;
  name: Look;
  pronoun: Look;
  vp: Look;
  phienam: Look;
}
const NONE: Look = { get: () => undefined };
const firstOf = (k: string) => String.fromCodePoint(k.codePointAt(0)!);


export interface EngineOptions {
  maxPhraseLen?: number;
  useRules?: boolean;
  toSimplified?: boolean;
}

let t2s: ((s: string) => string) | null = null;
/** Nhớ kết quả cho chuỗi ngắn (tên riêng, tiêu đề): cùng tên được đổi lại ở mỗi chương khi biên tập. */
const simpMemo = new Map<string, string>();
export function toSimplified(s: string): string {
  if (!t2s) t2s = Converter({ from: 't', to: 'cn' });
  if (s.length > 24) return t2s(s);
  let v = simpMemo.get(s);
  if (v === undefined) {
    if (simpMemo.size > 50_000) simpMemo.clear();
    v = t2s(s);
    simpMemo.set(s, v);
  }
  return v;
}

const SURNAME = new Set([...'王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤楚萧柳慕云凌齐']);
const TITLES = new Set(['大人', '公子', '姑娘', '夫人', '老爷', '小姐', '先生', '少爷', '将军', '掌柜', '道长', '家主', '大哥', '大姐', '前辈', '师兄', '师姐', '师父', '阁老', '老板', '捕头', '大夫', '太医', '娘子', '兄弟', '世子', '郡主', '公公', '员外']);

export class QTEngine {
  private rules: RuleSet | null = null;
  private rulesVer = -1;
  private maxLen: number;
  private useRules: boolean;
  private simp: boolean;

  constructor(opts: EngineOptions = {}) {
    this.maxLen = Math.max(1, opts.maxPhraseLen ?? 20);
    this.useRules = opts.useRules ?? true;
    this.simp = opts.toSimplified ?? true;
  }

  private async ruleSet(): Promise<RuleSet> {
    if (!this.rules || this.rulesVer !== dictStore.version) {
      this.rules = new RuleSet(await dictStore.ruleLines());
      this.rulesVer = dictStore.version;
    }
    return this.rules;
  }

  private async buildLex(lines: string[], storyNames?: Map<string, StoryName>): Promise<Lex> {
    const firsts = new Set<string>();
    for (const line of lines) for (const run of line.matchAll(LEX_RUN)) for (const ch of run[0]) firsts.add(ch);
    const overlay = await dictStore.loadOverlay();
    // truyện: tên riêng CHỈ lấy từ từ điển riêng của truyện, không dùng Names chung (Names chung có nhiều mục sai như
    // 银子 = Ngân Tử, 齐家明 = Tề Gia Minh). Names chung chỉ dùng khi không có truyện (trang Đọc online).
    const table = async (t: 'name' | 'pronoun' | 'vp'): Promise<Look> => {
      const bs = await dictStore.buckets(t, firsts);
      const ov = overlay.get(t)!;
      return {
        get(k) {
          if (ov.has(k)) {
            const v = ov.get(k);
            // VP riêng của máy nằm ở tầng vpUser; null = người dùng đã xoá
            return v === null || t === 'vp' ? undefined : v;
          }
          return bs.get(firstOf(k))?.get(k);
        },
      };
    };
    const vpOv = overlay.get('vp')!;
    const vpUser: Look = { get: (k) => vpOv.get(k) ?? undefined };
    const pa = await dictStore.phienAm();
    const paOv = overlay.get('phienam')!;
    const phienam: Look = { get: (k) => paOv.get(k) ?? pa.get(k) };
    let story: Look = NONE;
    if (storyNames) {
      const m = new Map<string, string>();
      for (const n of storyNames.values()) m.set(toSimplified(n.han), n.vi);
      story = m;
    }
    return {
      story,
      vpUser,
      name: storyNames ? NONE : await table('name'),
      pronoun: await table('pronoun'),
      vp: await table('vp'),
      phienam,
    };
  }

  /**
   * Khớp dài nhất, cùng độ dài thì: tên riêng của truyện > VP riêng của máy > đại từ > VP chung (Names chung chỉ khi không có truyện).
   * VP riêng thắng cả VP chung dài hơn (người dùng đã tự sửa); tên riêng ngắn không lấn cụm VP chung dài hơn (陈大人 ≠ 陈大 + 人).
   */
  private best(line: string, i: number, maxL: number, lex: Lex, idSp: [number, number][] = []): [number, string, Kind] | null {
    let general: [number, string, Kind] | null = null;
    for (let L = maxL; L > 0; L--) {
      const key = line.slice(i, i + L);
      // tên riêng của truyện nằm trong thành ngữ (見獵心喜 ≠ tên 獵心喜) thì không dùng
      if (!general && !(idSp.length && insideIdiom(idSp, i, i + L))) {
        const v = lex.story.get(key);
        if (v !== undefined) return [L, v, 'story'];
      }
      const u = lex.vpUser.get(key);
      if (u !== undefined) return [L, firstMeaning(u), 'vp'];
      if (general) continue;
      let v = lex.name.get(key);
      if (v !== undefined) {
        general = [L, firstMeaning(v), 'name'];
        continue;
      }
      v = lex.pronoun.get(key);
      if (v !== undefined) {
        general = [L, firstMeaning(v), 'pronoun'];
        continue;
      }
      v = lex.vp.get(key);
      if (v !== undefined) general = [L, firstMeaning(v), 'vp'];
    }
    return general;
  }

  private nameLike(text: string, lex: Lex): string | null {
    const s = lex.story.get(text);
    if (s !== undefined) return s;
    const u = lex.vpUser.get(text);
    if (u !== undefined && firstMeaning(u)[0] !== firstMeaning(u)[0]?.toLowerCase()) return firstMeaning(u);
    for (const t of ['name', 'pronoun'] as const) {
      const v = lex[t].get(text);
      if (v !== undefined) return firstMeaning(v);
    }
    const v = lex.vp.get(text);
    if (v !== undefined) {
      const m = firstMeaning(v);
      if (m && m[0] !== m[0].toLowerCase()) return m;
    }
    return null;
  }

  private tokenize(line: string, lex: Lex, active: Rule[] | null, idSp: [number, number][] = []): RawTok[] {
    const n = line.length;
    const spans = new Map<number, [number, string]>();
    if (active && active.length) for (const [s, e, out] of this.ruleSpans(line, lex, active)) spans.set(s, [e, out]);
    const starts = [...spans.keys()].sort((a, b) => a - b);
    const toks: RawTok[] = [];
    let quoteOpen = false;
    let i = 0;
    while (i < n) {
      const sp = spans.get(i);
      if (sp) {
        toks.push([i, sp[0], sp[1], 'rule', 'word']);
        i = sp[0];
        continue;
      }
      const ch = line[i];
      if (isLex(ch)) {
        let limit = n;
        for (const s of starts) {
          if (s > i) {
            limit = s;
            break;
          }
        }
        let j = i;
        while (j < n && j < limit && isLex(line[j])) j++;
        const hit = this.best(line, i, Math.min(this.maxLen, j - i), lex, idSp);
        if (hit) {
          toks.push([i, i + hit[0], hit[1], hit[2], 'word']);
          i += hit[0];
        } else {
          const v = lex.phienam.get(ch);
          toks.push(v !== undefined ? [i, i + 1, firstMeaning(v), 'phienam', 'word'] : [i, i + 1, ch, 'raw', 'word']);
          i++;
        }
        continue;
      }
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      ALNUM_RE.lastIndex = i;
      const m = ALNUM_RE.exec(line);
      if (m) {
        toks.push([i, i + m[0].length, m[0].normalize('NFKC'), 'raw', 'word']);
        i += m[0].length;
        continue;
      }
      if (ELLIPSIS.includes(ch)) {
        let j = i;
        while (j < n && ELLIPSIS.includes(line[j])) j++;
        toks.push([i, j, '...', 'punct', 'close']);
        i = j;
        continue;
      }
      if (ch === '—') {
        let j = i;
        while (j < n && line[j] === '—') j++;
        toks.push([i, j, '—', 'punct', 'mid']);
        i = j;
        continue;
      }
      if (ch === '"') {
        toks.push([i, i + 1, '"', 'punct', quoteOpen ? 'close' : 'open']);
        quoteOpen = !quoteOpen;
        i++;
        continue;
      }
      const p = PUNCT[ch];
      if (p) {
        toks.push([i, i + 1, p[0], 'punct', p[1]]);
        i++;
        continue;
      }
      toks.push([i, i + 1, ch.normalize('NFKC'), 'raw', 'word']);
      i++;
    }
    // họ + chức danh (陈大人, 白姑娘): viết hoa họ. Trước đây nhờ file Names chung (陈大人 = Trần đại nhân); truyện nay không dùng Names chung
    for (let k = 0; k + 1 < toks.length; k++) {
      const a = toks[k], b = toks[k + 1];
      if (a[1] - a[0] !== 1 || (a[3] !== 'phienam' && a[3] !== 'vp') || !SURNAME.has(line[a[0]])) continue;
      if (b[0] !== a[1] || !TITLES.has(line.slice(b[0], b[0] + 2))) continue; // token sau có thể dài hơn (大人来了)
      const hv = lex.phienam.get(line[a[0]]); // 齐 trong VP là "đủ": lấy âm Hán Việt
      const v = hv !== undefined ? firstMeaning(hv) : a[2];
      a[2] = v.charAt(0).toUpperCase() + v.slice(1);
      a[3] = 'phienam';
    }
    return toks;
  }

  private ruleSpans(line: string, lex: Lex, active: Rule[]): [number, number, string][] {
    const cands: [number, number, string][] = [];
    for (const r of active) {
      if (r.literal && !line.includes(r.literal)) continue;
      compileRule(r);
      if (!r.rx) continue;
      const rx = r.rx;
      let pos = 0;
      while (pos <= line.length) {
        rx.lastIndex = pos;
        const m = rx.exec(line);
        if (!m) break;
        if (m[0].length === 0) {
          pos = m.index + 1;
          continue;
        }
        const caps: string[] = [];
        let ok = true;
        for (let gi = 0; gi < r.tags.length; gi++) {
          const txt = m.groups?.[`t${gi}`] ?? '';
          const val = this.capture(r.tags[gi], txt, lex);
          if (val === null) {
            ok = false;
            break;
          }
          caps.push(val);
        }
        if (ok) {
          const out = r.rhs.replace(/\{(\d+)\}/g, (_, d) => caps[+d] ?? '');
          cands.push([m.index, m.index + m[0].length, out.trim()]);
          pos = m.index + m[0].length;
        } else pos = m.index + 1;
      }
    }
    cands.sort((a, b) => b[1] - b[0] - (a[1] - a[0]) || a[0] - b[0]);
    const taken: [number, number][] = [];
    const chosen: [number, number, string][] = [];
    for (const c of cands) {
      if (taken.some(([a, b]) => !(c[1] <= a || c[0] >= b))) continue;
      taken.push([c[0], c[1]]);
      chosen.push(c);
    }
    return chosen.sort((a, b) => a[0] - b[0]);
  }

  private capture(kind: string, text: string, lex: Lex): string | null {
    if (kind === 'n') return cnToArabic(text);
    if (kind === 'y') return cnToArabic(text, true);
    if (kind === 'pn' || kind === 'ne' || kind === 'ne|pn' || kind === 'ne|pn|vp') return this.nameLike(text, lex);
    return assemble(this.tokenize(text, lex, null), false, false)[0];
  }

  /** Dịch thô danh sách dòng. */
  async translateLines(lines: string[], storyNames?: Map<string, StoryName>, opts: { reorder?: boolean } = {}): Promise<LineResult[]> {
    const srcs = lines.map((l) => (this.simp ? toSimplified(l) : l));
    const lex = await this.buildLex(srcs, storyNames);
    const id = storyNames ? await idioms().catch(() => null) : null;
    let active: Rule[] | null = null;
    if (this.useRules) active = (await this.ruleSet()).activeFor(srcs.join('\n'));
    const res: LineResult[] = [];
    for (const src of srcs) {
      if (!src.trim()) {
        res.push({ src, text: '', tokens: [] });
        continue;
      }
      let toks = this.tokenize(src, lex, active, storyNames && id ? id.spans(src) : []);
      if (opts.reorder) toks = reorderLine(src, toks); // sắp lại trật tự câu (reorder.ts), chỉ cho nội dung chương
      const [text, tokens] = assemble(toks, true, true);
      res.push({ src, text, tokens });
    }
    return res;
  }

  async translateText(text: string, storyNames?: Map<string, StoryName>): Promise<string> {
    return (await this.translateLines([text], storyNames))[0].text;
  }
}

function assemble(toks: RawTok[], capStart: boolean, applyCap: boolean): [string, Token[]] {
  const parts: string[] = [];
  const out: Token[] = [];
  let pos = 0;
  let prev: Cls | null = null;
  let cap = capStart;
  let colon = false;
  for (const [ss, se, o, kind, cls] of toks) {
    if (o === '') continue;
    let text = o;
    if (cls === 'word') {
      if (applyCap && cap && /^\p{L}/u.test(text)) {
        text = text[0].toLocaleUpperCase('vi') + text.slice(1);
        cap = false;
      } else if (/^[\p{L}\p{N}]/u.test(text)) cap = false;
    } else if (cls === 'open' && colon) cap = applyCap;
    let space = false;
    if (prev !== null) {
      if (cls === 'mid' || prev === 'mid') space = true;
      else if ((prev === 'word' || prev === 'close') && (cls === 'word' || cls === 'open')) space = true;
    }
    if (space) {
      parts.push(' ');
      pos++;
    }
    const s = pos;
    parts.push(text);
    pos += text.length;
    out.push({ os: s, oe: pos, ss, se, kind });
    if (['.', '!', '?', '...'].includes(text) && cls === 'close') {
      cap = applyCap;
      colon = false;
    } else if (text === ':' && cls === 'close') colon = true;
    else if (cls !== 'open') colon = false;
    prev = cls;
  }
  return [parts.join(''), out];
}

export const engine = new QTEngine();
