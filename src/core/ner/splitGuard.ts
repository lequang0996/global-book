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
    for (const side of ['tail', 'head'] as const) {
      const y = side === 'tail' ? ch.slice(0, -1).join('') : ch.slice(1).join('');
      const lone = side === 'tail' ? ch[ch.length - 1] : ch[0];
      if (side === 'tail' && SUFFIX.has(lone)) continue;
      // tên dài gặp nhiều hơn tên ngắn: tên dài mới là tên thật (坤宁宫 nhiều hơn 坤宁)
      if ((counts.get(x) || 0) > (counts.get(y) || 0) && !storyNames.has(y)) continue;
      if (!(await known(y, c.count))) continue;
      let seen = 0, glued = 0;
      for (const l of ctx) {
        for (let at = l.indexOf(x); at >= 0; at = l.indexOf(x, at + x.length)) {
          seen++;
          const near = side === 'tail' ? l.slice(at + x.length, at + x.length + 4) : l.slice(Math.max(0, at - 4), at);
          for (let n = Math.min(4, near.length); n >= 1; n--) {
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
        break;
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
