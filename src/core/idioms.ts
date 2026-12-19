/**
 * Thành ngữ / tục ngữ tiếng Trung (`src/assets/idioms.json`: danh sách ~30 nghìn thành ngữ giản thể lấy từ chinese-xinhua (MIT,
 * xem `src/assets/idioms-LICENSE.txt`) + nghĩa thuần Việt của các thành ngữ hay gặp trong truyện). Dùng cho biên tập trên máy:
 *  - tên riêng nằm trong thành ngữ không được thay bằng tên giữ chỗ (見獵心喜 từng bị Names nhận 獵心喜 là tên người → "gặp Liệp Tâm Hỉ"),
 *    để AI chuyên dụng tự dịch cả thành ngữ (thử trên máy tính: nó dịch đúng nghĩa thuần Việt phần lớn thành ngữ);
 *  - AI để nguyên âm Hán Việt (气定神闲 → "khí định thần nhàn") thì đổi sang nghĩa thuần Việt trong từ điển;
 *  - Phân tích Names không tick sẵn "tên" nằm trong thành ngữ (`markCommonWords`).
 * Đã thử thay cả thành ngữ bằng tên giữ chỗ rồi đổi lại nghĩa: câu sai trật tự ("khiến Trương Tam hắn") nên không dùng.
 */

interface IdiomData {
  /** thành ngữ giản thể, ngăn cách bằng | */
  w: string;
  /** nghĩa thuần Việt (chỉ các thành ngữ hay gặp) */
  m: Record<string, string>;
}

export interface Idioms {
  /** các đoạn [đầu, cuối) là thành ngữ trong chuỗi giản thể (khớp dài nhất, không chồng nhau) */
  spans(s: string): [number, number][];
  meaning(w: string): string | undefined;
  has(w: string): boolean;
}

let loading: Promise<Idioms> | null = null;

/** Nạp từ điển thành ngữ (lần đầu ~0,1 giây). */
export function idioms(): Promise<Idioms> {
  return (loading ??= import('../assets/idioms.json').then((mod) => build((mod as { default: IdiomData }).default)));
}

function build(d: IdiomData): Idioms {
  const set = new Set(d.w.split('|'));
  for (const k of Object.keys(d.m)) set.add(k);
  // độ dài có thể theo chữ đầu (dài trước)
  const lens = new Map<string, number[]>();
  for (const w of set) {
    const f = w[0];
    const a = lens.get(f) || [];
    if (!a.includes(w.length)) a.push(w.length);
    lens.set(f, a);
  }
  for (const a of lens.values()) a.sort((x, y) => y - x);
  return {
    spans(s) {
      const out: [number, number][] = [];
      for (let i = 0; i < s.length; i++) {
        const ls = lens.get(s[i]);
        if (!ls) continue;
        for (const L of ls) {
          if (i + L > s.length) continue;
          if (set.has(s.substr(i, L))) {
            out.push([i, i + L]);
            i += L - 1;
            break;
          }
        }
      }
      return out;
    },
    meaning: (w) => d.m[w],
    has: (w) => set.has(w),
  };
}

/**
 * Đoạn [a, b) nằm trọn trong một thành ngữ và ngắn hơn nó (獵心喜 trong 見獵心喜). Tên dính sát thành ngữ mà không nằm trong nó,
 * hoặc tên trùng cả thành ngữ (tên chiêu thức 森罗万象 người dùng đã lưu) thì vẫn là tên.
 */
export const insideIdiom = (spans: [number, number][], a: number, b: number) => spans.some(([s, e]) => s <= a && b <= e && b - a < e - s);

const flat = (s: string) => s.normalize('NFC').toLowerCase();

/**
 * Bản dịch còn để nguyên âm Hán Việt của thành ngữ (có nghĩa thuần Việt trong từ điển) thì đổi sang nghĩa đó.
 * hv: âm Hán Việt của từng chữ (PhienAm). Ở đầu câu thì viết hoa chữ đầu của nghĩa.
 */
export function plainIdioms(out: string, src: string, id: Idioms, hv: (ch: string) => string | undefined): string {
  out = out.normalize('NFC');
  for (const [a, b] of id.spans(src)) {
    const w = src.slice(a, b);
    const m = id.meaning(w);
    if (!m) continue;
    const parts = [...w].map((c) => (hv(c) || '').split(/[\/|,]/)[0].trim());
    if (parts.some((p) => !p)) continue;
    const reading = flat(parts.join(' '));
    const low = flat(out);
    let at = low.indexOf(reading);
    // đúng cả từ (không khớp giữa chữ khác)
    const letter = (c: string | undefined) => !!c && /\p{L}/u.test(c);
    while (at >= 0 && (letter(low[at - 1]) || letter(low[at + reading.length]))) at = low.indexOf(reading, at + 1);
    if (at < 0) continue;
    // đầu câu (đầu dòng, sau dấu kết câu / mở ngoặc kép) thì viết hoa chữ đầu; giữa câu viết thường (AI hay viết hoa âm Hán Việt như tên)
    const head = /(^|[.!?…:]\s*|[“"「‘(（]\s*)$/u.test(out.slice(0, at));
    const rep = head ? m[0].toUpperCase() + m.slice(1) : m;
    out = out.slice(0, at) + rep + out.slice(at + reading.length);
  }
  return out;
}
