/**
 * Chuyển tên chữ Hán sang:
 *  - Hán Việt kiểu file Name (viết hoa từng âm tiết, hậu tố chức danh/địa danh viết thường) — bản tiếng Việt
 *  - Pinyin không dấu (Wang Huiling, Qingyun Zong) — dùng cho các ngôn ngữ khác tiếng Việt
 */
import pinyinGroups from '../../assets/pinyin.json';
import { toSimplified } from '../qt/engine';

const TITLE_TAILS = [
  '大掌柜', '掌柜', '大人', '先生', '公子', '世子', '皇子', '小子', '夫人', '小姐', '郡主', '施主', '管家', '侍郎', '大匠',
  '皇帝', '大帝', '子爵', '提督', '公主', '主簿', '和尚', '大夫', '秀才', '陛下', '仙人', '老太', '妹妹',
  '三哥', '老二', '老三', '老六', '老七', '卿', '伯', '大伴', '府尹', '宗主', '王世子',
  '氏', '某', '兄', '哥', '叔', '弟', '姐', '王', '帝', '娘', '神', '婿',
].sort((a, b) => b.length - a.length);
const PLACE_TAILS = ['街', '山', '城', '州', '殿', '寺', '河', '府', '司', '堂', '院', '洞', '市', '池', '谷', '庵', '村', '教', '家', '宗', '居', '法'].sort(
  (a, b) => b.length - a.length,
);
const NUMERAL_BEFORE = '大二四五六七八九十小';
const NUMERAL_TITLES = ['公子', '小姐'];
const WHOLE_WORD_LOWER = new Set(['閣老']);
const CHAR_OVERRIDE: Record<string, string> = { 兔: 'thỏ' };
const TAIL_CHAR_OVERRIDE: Record<string, string> = { 街: 'phố', 婿: 'rể' };
const TAIL_WORD_OVERRIDE: Record<string, string> = { 小姐: 'tiểu thư', 郡主: 'quận chúa', 公主: 'công chúa', 施主: 'thí chủ' };
const SURNAME_OVERRIDE: Record<string, string> = { 何: 'hàn', 肖: 'tiêu', 祁: 'kỳ' };
const DOTS = '·・';
const COMPOUND_SURNAMES = new Set([
  '欧阳', '司马', '上官', '诸葛', '东方', '慕容', '令狐', '皇甫', '独孤', '南宫', '西门', '公孙', '宇文', '长孙', '夏侯', '尉迟', '端木', '司徒', '司空', '轩辕', '百里', '呼延', '澹台', '万俟',
]);

const cap = (s: string) => (s ? s[0].toLocaleUpperCase('vi') + s.slice(1) : s);

function lowercaseTailLen(key: string, person: boolean): number {
  const chars = [...key];
  const n = chars.length;
  for (const t of person ? TITLE_TAILS : PLACE_TAILS) {
    const tl = [...t].length;
    if (n > tl && key.endsWith(t)) {
      let extra = 0;
      if (NUMERAL_TITLES.includes(t) && n > tl + 1 && NUMERAL_BEFORE.includes(chars[n - tl - 1])) extra = 1;
      return tl + extra;
    }
  }
  return 0;
}

/** Hán Việt kiểu file Name. readings: chữ -> âm Hán Việt đầu tiên (chữ thường). */
export function hanVietName(key: string, readings: Map<string, string>, person: boolean): { vi: string; complete: boolean } {
  const chars = [...key];
  let complete = true;
  const syl: string[] = chars.map((c, i) => {
    if (DOTS.includes(c)) return '·';
    let s = CHAR_OVERRIDE[c] || readings.get(c) || readings.get(toSimplified(c));
    if (i === 0 && SURNAME_OVERRIDE[c]) s = SURNAME_OVERRIDE[c];
    if (!s) {
      complete = false;
      return c;
    }
    return s;
  });
  const k = lowercaseTailLen(key, person);
  if (k) {
    const tail = chars.slice(chars.length - k).join('');
    const word = Object.keys(TAIL_WORD_OVERRIDE).find((w) => tail.endsWith(w));
    if (word) syl.splice(chars.length - [...word].length, [...word].length, ...TAIL_WORD_OVERRIDE[word].split(' '));
    else if (TAIL_CHAR_OVERRIDE[tail[tail.length - 1]]) syl[syl.length - 1] = TAIL_CHAR_OVERRIDE[tail[tail.length - 1]];
  }
  const out = syl.map(cap);
  if (k) for (let i = out.length - k; i < out.length; i++) if (i >= 0) out[i] = out[i].toLocaleLowerCase('vi');
  if (WHOLE_WORD_LOWER.has(key)) out[out.length - 1] = out[out.length - 1].toLocaleLowerCase('vi');
  return { vi: out.join(' ').replace(/\s*·\s*/g, ' · '), complete };
}

let pyMap: Map<string, string> | null = null;
function py(ch: string): string {
  if (!pyMap) {
    pyMap = new Map();
    for (const [p, chars] of Object.entries(pinyinGroups as Record<string, string>)) for (const c of chars) pyMap.set(c, p);
  }
  return pyMap.get(ch) || pyMap.get(toSimplified(ch)) || '';
}

/** Pinyin không dấu kiểu tên riêng: họ tách riêng, tên viết liền (Wang Huiling); địa danh: phần tên liền + hậu tố tách (Qingyun Zong). */
export function pinyinName(key: string, person: boolean): string {
  const chars = [...key];
  const parts = key.split(new RegExp(`[${DOTS}]`));
  if (parts.length > 1) return parts.map((p) => pinyinName(p, person)).join(' · ');
  const syl = chars.map((c) => py(c) || c);
  const joinCap = (arr: string[]) => cap(arr.join(''));
  if (person) {
    const k = lowercaseTailLen(key, true);
    const nameChars = chars.length - k;
    const s = toSimplified(chars.slice(0, 2).join(''));
    const sn = COMPOUND_SURNAMES.has(s) && nameChars > 2 ? 2 : 1;
    const out: string[] = [joinCap(syl.slice(0, sn))];
    if (nameChars > sn) out.push(joinCap(syl.slice(sn, nameChars)));
    if (k) out.push(syl.slice(nameChars).join(''));
    return out.join(' ');
  }
  const k = lowercaseTailLen(key, false);
  const main = syl.slice(0, chars.length - k);
  return [joinCap(main), ...(k ? [cap(syl.slice(chars.length - k).join(''))] : [])].filter(Boolean).join(' ');
}
