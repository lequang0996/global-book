/**
 * Chặn tự lưu tên bị dính chữ của từ bên cạnh. LAC (giống công cụ gốc) đôi khi cắt "陈迹|若有所思" thành tên 陈迹若,
 * "明|陈迹" thành 明陈迹. Bộ phân tích KHÔNG đổi (danh sách ứng viên vẫn giống Quick Translate Me); ở đây chỉ bỏ tick sẵn
 * (nên `autoNames` không tự lưu) và ghi `split` để bảng phân tích nhắc người dùng.
 *
 * Một ứng viên X bị coi là dính khi bỏ chữ cuối (hoặc chữ đầu) còn lại tên Y đã biết (≥ 2 chữ; có trong từ điển riêng,
 * Names, hoặc trong lần phân tích này xuất hiện nhiều gấp đôi X) VÀ ở ít nhất một nửa số chỗ X xuất hiện, chữ bị bỏ
 * ghép với các chữ ngay sau (hoặc ngay trước) thành một cụm có trong VietPhrase. Không tách hậu tố địa danh / tổ chức
 * (`SUFFIX`), và không tách khi tên dài gặp nhiều hơn tên ngắn (trừ khi tên ngắn đã ở từ điển riêng).
 */
import { dictStore } from '../qt/dict';
import { toSimplified } from '../qt/engine';
import type { NameCandidate } from './analyze';
import { idioms } from '../idioms';

const MAX_CTX = 20;
/** Chữ cuối thường là một phần của tên địa danh / tổ chức / danh xưng (坤宁宫, 三山会, 刘阁老): không tách. */
const SUFFIX = new Set([...'宫殿阁亭楼台院府宅堂寺庙观庵祠山峰岭谷洞崖河江湖海泉溪港湾岛州郡县城镇村乡巷街路桥门关驿营寨国朝会帮派宗教盟司部卫军园林坊庄铺馆斋老公伯侯王妃']);

export async function markSplitNames(
  cands: NameCandidate[],
  counts: Map<string, number>, // số lần xuất hiện theo khoá giản thể trong lần phân tích này
  storyNames: Set<string>, // khoá giản thể của từ điển riêng
  lines: Map<string, string[]>, // khoá giản thể -> các dòng (giản thể) chứa tên
): Promise<void> {
  const vpMemo = new Map<string, boolean>();
  const isVp = async (s: string) => {
    if (!vpMemo.has(s)) vpMemo.set(s, !!(await dictStore.get('vp', s)));
    return vpMemo.get(s)!;
  };
  const known = async (y: string, xCount: number) =>
    [...y].length >= 2 && (storyNames.has(y) || (counts.get(y) || 0) >= 2 * xCount || !!(await dictStore.get('name', y)));

  for (const c of cands) {
    const x = c.dictKey;
    const ch = [...x];
    if (ch.length < 3) continue;
    const ctx = (lines.get(x) || []).slice(0, MAX_CTX);
    if (!ctx.length) continue;
    // bỏ 1 hoặc 2 chữ ở cuối / đầu (陈迹 + 站在, 陈迹 + 策马), phần còn lại ≥ 2 chữ
    search: for (const side of ['tail', 'head'] as const) {
      // bỏ 2 chữ chỉ với tên người (陈迹策马); địa danh / tổ chức hay ghép 2 tên (京城太医院, 中军都督府)
      for (let k = 1; k <= (c.type === 'PER' ? 2 : 1) && ch.length - k >= 2; k++) {
        const y = side === 'tail' ? ch.slice(0, -k).join('') : ch.slice(k).join('');
        const lone = side === 'tail' ? ch.slice(-k).join('') : ch.slice(0, k).join('');
        if (side === 'tail' && [...lone].some((z) => SUFFIX.has(z))) continue;
        // tên dài gặp nhiều hơn tên ngắn: tên dài mới là tên thật (坤宁宫 nhiều hơn 坤宁)
        if ((counts.get(x) || 0) > (counts.get(y) || 0) && !storyNames.has(y)) continue;
        if (!(await known(y, c.count))) continue;
        let seen = 0, glued = 0;
        for (const l of ctx) {
          for (let at = l.indexOf(x); at >= 0; at = l.indexOf(x, at + x.length)) {
            seen++;
            const near = side === 'tail' ? l.slice(at + x.length, at + x.length + 4) : l.slice(Math.max(0, at - 4), at);
            // n = 0: phần bị bỏ tự nó là một từ (策马)
            for (let n = Math.min(4, near.length); n >= (k > 1 ? 0 : 1); n--) {
              const phrase = side === 'tail' ? lone + near.slice(0, n) : near.slice(near.length - n) + lone;
              if (await isVp(phrase)) {
                glued++;
                break;
              }
            }
          }
        }
        if (seen && glued * 2 >= seen) {
          c.checked = false;
          c.split = y;
          break search;
        }
      }
    }
  }
}

/** Gom số lần xuất hiện theo khoá giản thể (cộng mọi loại thực thể). */
export function countBySimplified(totals: Map<string, Record<string, number>>): Map<string, number> {
  const m = new Map<string, number>();
  for (const [k, tc] of totals) {
    const s = toSimplified(k);
    m.set(s, (m.get(s) || 0) + Object.values(tc).reduce((a, b) => a + b, 0));
  }
  return m;
}

/** Nghĩa đầu của cụm trong VP chung nếu là từ thường (viết thường), không phải tên. */
async function commonMeaning(s: string): Promise<string | null> {
  const v = await dictStore.get('vp', s);
  const m = v ? v.split(/[\/|]/)[0].trim() : '';
  return m && m === m.toLowerCase() ? m : null; // "tỉnh Trung Thư", "người Hồ" có tên riêng bên trong: không tính
}

/** so sánh bỏ dấu, bỏ khoảng trắng: "quang minh đỉnh" = "Quang Minh Đính" */
const flat = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').replace(/\s+/g, '').toLowerCase();
/** chữ cuối hay là lời dẫn thoại: 朗声道 = 朗声 (lớn tiếng) + 道 (nói) */
const SPEECH = new Set([...'道说說笑问問答叫喊喝叹嘆骂罵吼']);
/** tên rất hay gặp (nhân vật chính 陈迹 = "việc đã qua" trong VP) không xét theo nghĩa VP */
const FREQUENT = 200;

/**
 * Tên trùng từ thông dụng (không tick sẵn, ghi `common`), nghĩa VP phải khác hẳn âm Hán Việt (bỏ dấu):
 * (a) cả tên là một từ thường trong VietPhrase (策马 = giục ngựa), không có hậu tố địa danh / tổ chức, không phải tên rất hay gặp;
 * (b) tên kết thúc bằng chữ dẫn thoại, phần trước là từ thường (朗声道 = cất cao giọng + 道);
 * (c) chữ cuối của tên gần như luôn ghép với chữ kế tiếp thành từ thường (陈大 + 人 = 大人, 劳烦帮 + 忙): ≥ 80% số chỗ, ≥ 2 chỗ;
 * (d) tên nằm trong một thành ngữ (`idioms.ts`) ở ít nhất một nửa số chỗ (獵心喜 trong 見獵心喜).
 */
export async function markCommonWords(cands: NameCandidate[], lines: Map<string, string[]>): Promise<void> {
  const id = await idioms().catch(() => null);
  for (const c of cands) {
    if (c.split) continue;
    const x = c.dictKey;
    const ch = [...x];
    if (ch.length < 2) continue;
    const vi = c.vi.split(/\s+/);
    let m: string | null = null;
    if (id) {
      let seen = 0, inside = 0, word = '';
      for (const l of (lines.get(x) || []).slice(0, MAX_CTX)) {
        const spans = id.spans(l);
        for (let at = l.indexOf(x); at >= 0; at = l.indexOf(x, at + x.length)) {
          seen++;
          const sp = spans.find(([a, b]) => a <= at && at + x.length <= b);
          if (sp) {
            inside++;
            word = l.slice(sp[0], sp[1]);
          }
        }
      }
      if (seen && inside * 2 >= seen) m = word;
    }
    if (!m && c.count < FREQUENT && !SUFFIX.has(ch[ch.length - 1])) {
      const mx = await commonMeaning(x);
      if (mx && flat(mx) !== flat(c.vi)) m = mx;
    }
    if (!m && ch.length >= 3 && SPEECH.has(ch[ch.length - 1])) {
      const my = await commonMeaning(ch.slice(0, -1).join(''));
      if (my && flat(my) !== flat(vi.slice(0, ch.length - 1).join(''))) m = `${my} + ${ch[ch.length - 1]}`;
    }
    if (!m) {
      let seen = 0, glued = 0, word = '';
      const last = ch[ch.length - 1];
      for (const l of (lines.get(x) || []).slice(0, MAX_CTX)) {
        for (let at = l.indexOf(x); at >= 0; at = l.indexOf(x, at + x.length)) {
          seen++;
          const near = l.slice(at + x.length, at + x.length + 2);
          for (let n = near.length; n >= 1; n--) {
            const w = last + near.slice(0, n);
            if (await commonMeaning(w)) {
              glued++;
              word = w;
              break;
            }
          }
        }
      }
      if (seen >= 2 && glued >= seen * 0.8) m = `${ch.slice(0, -1).join('')} + ${word}`;
    }
    if (m) {
      c.checked = false;
      c.common = m;
    }
  }
}
