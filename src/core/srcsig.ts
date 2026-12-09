/**
 * Dấu vân tay nguyên văn tiếng Trung của một chương (MinHash trên cụm 3 chữ Hán), lưu kèm bản biên tập trên Drive.
 * Cùng một truyện có thể đọc từ nhiều nguồn (sto9, 69shuba…): nguồn khác có thể đánh số chương lệch, tách/gộp chương.
 * Máy lấy bản biên tập từ Drive chỉ dùng khi nguyên văn của mình giống nguyên văn đã dùng để biên tập.
 * Chỉ xét chữ Hán (bỏ dấu câu, chữ Latin, khoảng trắng; phồn thể -> giản thể) nên quảng cáo/rác khác nhau ít ảnh hưởng.
 */
import { toSimplified } from './qt/engine';

const K = 64; // số hàm băm
const VER = 's1';

function hash32(s: string, seed: number): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // trộn thêm để các seed khác nhau độc lập hơn
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  return h >>> 0;
}

/** Chuỗi dấu vân tay ("s1:" + K số hex 8 ký tự); rỗng nếu chương quá ngắn. */
export function sourceSig(lines: string[]): string {
  const han = toSimplified(lines.join('')).replace(/[^㐀-鿿]/g, '');
  if (han.length < 50) return '';
  const mins = new Array<number>(K).fill(0xffffffff);
  for (let i = 0; i + 3 <= han.length; i++) {
    const g = han.slice(i, i + 3);
    for (let k = 0; k < K; k++) {
      const v = hash32(g, k * 0x9e3779b1);
      if (v < mins[k]) mins[k] = v;
    }
  }
  return `${VER}:${mins.map((v) => v.toString(16).padStart(8, '0')).join('')}`;
}

/** Độ giống (0–1, ước lượng Jaccard); null nếu không so được (thiếu dấu vân tay, khác phiên bản). */
export function sigSimilarity(a: string, b: string): number | null {
  if (!a || !b) return null;
  const [va, ha] = a.split(':');
  const [vb, hb] = b.split(':');
  if (va !== vb || !ha || ha.length !== hb?.length) return null;
  let same = 0;
  for (let k = 0; k < K; k++) if (ha.slice(k * 8, k * 8 + 8) === hb.slice(k * 8, k * 8 + 8)) same++;
  return same / K;
}

/** Ngưỡng coi là cùng một chương: cùng chương khác nguồn (khác rác, dấu câu, phồn/giản) ~100%; nửa chương (nguồn tách đôi) ~55%; chương khác ~0%. */
export const SAME_CHAPTER = 0.7;
