/**
 * Model LAC của vbook (2 lớp BiGRU + FC + CRF, gán nhãn trên TỪNG KÝ TỰ), chạy hoàn toàn trên máy.
 * Chuyển đúng từ bản tham chiếu `vbook_lac.py` (công cụ Quick Translate Me):
 *  - tách câu tại \n ! ? 。 ！ ？ (giữ dấu tách ở cuối câu), không tiền tách từ, không đổi giản thể
 *  - gộp nhãn `-I` vào cụm trước, lấy cụm PER / LOC / ORG / TIME
 *  - mỗi chương: cụm ≤ 8 chữ, toàn chữ Hán, không phải chức danh/xưng hô (nhanxung.txt)
 * Module thuần (không IndexedDB/DOM) để chạy được trong worker lẫn trong Node (kiểm tra với đáp án).
 */

const EMB = 128;
const HID = 128;
const TAGS = 59;
const G = 3 * HID; // 384: z | r | h~
const SENT_SPLIT = new Set(['\n', '!', '?', '。', '！', '？']);
export const STORE_MAX_LEN = 8;
const HAN_RE = /^[㐀-䶿一-鿿\u{20000}-\u{2ebef}]+$/u;
const KEEP = new Set(['PER', 'LOC', 'ORG', 'TIME']);
const f32 = Math.fround;

export interface LacFiles {
  weights: ArrayBuffer;
  word: string; // model/word.dic   id \t chữ
  tag: string; // model/tag.dic    id \t nhãn
  q2b: string; // model/q2b.dic    chữ toàn khổ \t chữ thường
  nhanxung: string; // nhanxung.txt     chức danh=...
}

/** {cụm: {loại: số lần}} — thứ tự khoá loại = thứ tự gặp lần đầu trong chương (quyết định "loại đầu tiên"). */
export type ChapterEnts = Record<string, Record<string, number>>;

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Nhân LAC bằng WebAssembly SIMD (scripts/wasm/lac.as.ts, AssemblyScript): gemm khối 4 hàng, GRU chạy theo lô
 * nhiều câu cùng lúc, Viterbi. Phép tính float32 như NumPy; kết quả giống hệt bản JS (đã kiểm với 742 chương).
 */
const LAC_WASM = 'AGFzbQEAAAABKgRgAXwBfGAJf39/f39/f39/AGAMf39/f39/f39/f39/AGAGf39/f39/AAMGBQEAAAIDBQMBACAHIQQEZ2VtbQAAA2dydQADB3ZpdGVyYmkABAZtZW1vcnkCAAwBAQrZHAXdCwMJfQ17C38gBEECdCEgIAdBAnQhIQNAIB9BBGogBkwEQCABIB8gIWxqIiYgIWoiIiAhaiIjICFqISQgAiAIIB9sQQJ0aiEnIAhBAnQhKEEAIQQDQCAEQQJqIANMBED9DAAAAAAAAAAAAAAAAAAAAAAhF/0MAAAAAAAAAAAAAAAAAAAAACEY/QwAAAAAAAAAAAAAAAAAAAAAIRn9DAAAAAAAAAAAAAAAAAAAAAAhFv0MAAAAAAAAAAAAAAAAAAAAACET/QwAAAAAAAAAAAAAAAAAAAAAIRT9DAAAAAAAAAAAAAAAAAAAAAAhFf0MAAAAAAAAAAAAAAAAAAAAACESIAAgBCAgbGoiKSAgaiElQQAhBwNAIAcgIEkEQCAXIAcgKWr9AAQAIh0gByAmav0ABAAiGv3mAf3kASEXIBggHSAHICJq/QAEACIb/eYB/eQBIRggGSAdIAcgI2r9AAQAIhz95gH95AEhGSAWIB0gByAkav0ABAAiHv3mAf3kASEWIBMgByAlav0ABAAiHSAa/eYB/eQBIRMgFCAdIBv95gH95AEhFCAVIB0gHP3mAf3kASEVIBIgHSAe/eYB/eQBIRIgB0EQaiEHDAELCyAX/R8AIBf9HwGSIBf9HwIgF/0fA5KSIQ4gGP0fACAY/R8BkiAY/R8CIBj9HwOSkiEPIBn9HwAgGf0fAZIgGf0fAiAZ/R8DkpIhECAW/R8AIBb9HwGSIBb9HwIgFv0fA5KSIQogE/0fACAT/R8BkiAT/R8CIBP9HwOSkiELIBT9HwAgFP0fAZIgFP0fAiAU/R8DkpIhDCAV/R8AIBX9HwGSIBX9HwIgFf0fA5KSIQ0gEv0fACAS/R8BkiAS/R8CIBL9HwOSkiEJIAUEQCAOIAUgBEECdGoqAgAiEZIhDiAPIBGSIQ8gECARkiEQIAogEZIhCiALIAUgBEEBakECdGoqAgAiEZIhCyAMIBGSIQwgDSARkiENIAkgEZIhCQsgBEECdCIHICdqIiUgDjgCACAlIAs4AgQgJyAoaiAHaiIlIA84AgAgJSAMOAIEICcgKEEBdGogB2oiJSAQOAIAICUgDTgCBCAnIChBA2xqIAdqIgcgCjgCACAHIAk4AgQgBEECaiEEDAELCwNAIAMgBEoEQP0MAAAAAAAAAAAAAAAAAAAAACET/QwAAAAAAAAAAAAAAAAAAAAAIRT9DAAAAAAAAAAAAAAAAAAAAAAhFf0MAAAAAAAAAAAAAAAAAAAAACESIAAgBCAgbGohJUEAIQcDQCAHICBJBEAgEyAHICVq/QAEACIWIAcgJmr9AAQA/eYB/eQBIRMgFCAWIAcgImr9AAQA/eYB/eQBIRQgFSAWIAcgI2r9AAQA/eYB/eQBIRUgEiAWIAcgJGr9AAQA/eYB/eQBIRIgB0EQaiEHDAELCyAT/R8AIBP9HwGSIBP9HwIgE/0fA5KSIQsgFP0fACAU/R8BkiAU/R8CIBT9HwOSkiEMIBX9HwAgFf0fAZIgFf0fAiAV/R8DkpIhDSAS/R8AIBL9HwGSIBL9HwIgEv0fA5KSIQkgBQRAIAsgBSAEQQJ0aioCACIKkiELIAwgCpIhDCANIAqSIQ0gCSAKkiEJCyAEQQJ0IgcgJ2ogCzgCACAnIChqIAdqIAw4AgAgJyAoQQF0aiAHaiANOAIAICcgKEEDbGogB2ogCTgCACAEQQFqIQQMAQsLIB9BBGohHwwBCwsDQCAGIB9KBEAgASAfICFsaiEiIAIgCCAfbEECdGohI0EAIQQDQCADIARKBED9DAAAAAAAAAAAAAAAAAAAAAAhEiAAIAQgIGxqISRBACEHA0AgByAgSQRAIBIgByAkav0ABAAgByAiav0ABAD95gH95AEhEiAHQRBqIQcMAQsLIBL9HwAgEv0fAZIgEv0fAiAS/R8DkpIhCSAjIARBAnQiB2ogBQR9IAkgBSAHaioCAJIFIAkLOAIAIARBAWohBAwBCwsgH0EBaiEfDAELCwv9AwMCfwJ+BHwCfCAAvSIDQjSIp0H/D3EiAUHJB2siAkE/TwRARAAAAAAAAPA/IAJBgICAgHhPDQEaIAFBiQhPBEBEAAAAAAAAAAAgA0KAgICAgICAeFENAhogAEQAAAAAAADwP6AgAUH/D08NAhpEAAAAAAAAAABEAAAAAAAA8H8gA0IAUxsMAgtBACEBCyAARP6CK2VHFWdAokQAAAAAAAA4Q6AiBb0iBEL/AINCAYanQQN0QYAIaiICKQMIIARCLYZ8IQMgACAFRAAAAAAAADjDoCIARAAA+v5CLna/oqAgAEQ6O568mvcMvaKgIgAgAKIhBSACKwMAIACgIAUgAEQ8VFVVVVXFP6JEvf3/////3z+goqAgBSAFoiAARBfQpGcREYE/okSRKxfPVVWlP6CioCEAIAFFBEACfCAEQoCAgIAIg1AEQCADQoCAgICAgICIP32/IgUgBSAAoqBEAAAAAAAAAH+iDAELIANCgICAgICAgPA/fCIDvyIFIACiIQcgBSAHoCIGmUQAAAAAAADwP2MEfEQAAAAAAADwPyAGpiIIIAagIgAgCCAAoSAGoCAFIAahIAegoKAgCKEiAEQAAAAAAAAAAGEEfCADQoCAgICAgICAgH+DvwUgAAsFIAYLRAAAAAAAABAAogsMAQsgA78iBSAFIACioAsL+wQDA38EfAF+IAC9IghCIIinQf////8HcSECIAhCP4inIQMgAkH60I2CBE8EQCAAIABiBEAgAA8LIAMEQEQAAAAAAADwvw8LIABE7zn6/kIuhkBkBEAgAEQAAAAAAADgf6IPCwsgAkHC3Nj+A0sEQCAAQQEgA0EBdGsgAET+gitlRxX3P6JEAAAAAAAA4D8gAKag/AIgAkGyxcL/A0kbIgG3IgBEAADg/kIu5j+ioSIEIAQgAER2PHk17znqPaIiBKEiAKEgBKEhBAUgAkGAgMDkA0kEQCAADwsLIAAgAEQAAAAAAADgP6IiBqIiBSAFoiEHRAAAAAAAAAhAIAVE9BARERERob+iRAAAAAAAAPA/oCAHIAVEt9uqnhnOFL+iRIVV/hmgAVo/oCAHIAVELcMJbrf9ir6iRDlS5obKz9A+oKKgoqAiByAGoqEhBiAFIAcgBqFEAAAAAAAAGEAgACAGoqGjoiEGIAFFBEAgACAAIAaiIAWhoQ8LIAAgBiAEoaIgBKEgBaEhBCABQX9GBEAgACAEoUQAAAAAAADgP6JEAAAAAAAA4L+gDwsgAUEBRgRAIABEAAAAAAAA0L9jBEAgBCAARAAAAAAAAOA/oKFEAAAAAAAAAMCiDwsgACAEoUQAAAAAAAAAQKJEAAAAAAAA8D+gDwsgAaxC/wd8QjSGvyEFIAFBAEggAUE4SnIEQCAAIAShRAAAAAAAAPA/oCIAIACgRAAAAAAAAOB/oiAAIAWiIAFBgAhGG0QAAAAAAADwv6APCyAARAAAAAAAAPA/Qv8HIAGsfUI0hr8iAKEgBKFEAAAAAAAA8D8gBCAAoKEgAUEUSBugIAWiC5QFBAJ8Cn8CfQF+IApBACADQQl0/AsAA0AgASAQSgRAAkBBACEPA0AgAyAPSgR/IAQgD0ECdGooAgAgEEoFQQALBEAgD0EBaiEPDAELCyAPRQ0AIAUgCiALQYADQYABQQAgD0GAAUGAAxAAQQAhDgNAIA4gD0gEQCAAIAEgDmxBgAZsIAQgDkECdGooAgBBAWsgEGsgECAHGyIVQYAGbGogAmpBAnRqIRIgCyAOQYAMbGohEyAKIA5BCXRqIRRBACERA0AgEUGAAUkEQEQAAAAAAADwPyASIBFBAnQiFmoqAgAgEyAWaioCAJIgBiAWaioCAJK7mhABRAAAAAAAAPA/oKO2IRhEAAAAAAAA8D8gEkGABGogFmoqAgAgE0GABGogFmoqAgCSIAZBgARqIBZqKgIAkruaEAFEAAAAAAAA8D+go7YhGSASQYAIaiAWaioCACAZIBNBgAhqIBZqKgIAIAZBgAhqIBZqKgIAkpSSuyIMvUL///////////8AgyIavyENIBpCIIinIhdB6qeG/wNLBHwgF0GAgNCBBEsEfEQAAAAAAADwP0QAAAAAAAAAACANo6EFRAAAAAAAAPA/RAAAAAAAAABAIA0gDaAQAkQAAAAAAAAAQKCjoQsFIBdBrrHB/gNLBHwgDSANoBACIg0gDUQAAAAAAAAAQKCjBSAXQYCAwABPBHwgDUQAAAAAAAAAwKIQAiINmiANRAAAAAAAAABAoKMFIA0LCwshDSAUIBZqIhYgGCAWKgIAlEMAAIA/IBiTIA0gDKa2lJI4AgAgEUEBaiERDAELCyAIIAEgDmxBCHQgFUEIdGogCWpBAnRqIBRBgAT8CgAAIA5BAWohDgwBCwsgEEEBaiEQDAILCwsL5QICCH8CfSAEQewBaiEHIAQgAEHsAfwKAABBASELA0AgASALSgRAIAAgC0E7bCIGQQJ0aiEKIAMgBkEBdGohCUEAIQ0DQCANQTtIBEBDAACA/yEOQQAhBkEAIQgDQCAIQTtIBEAgBCAIQQJ0aioCACACIAhBO2wgDWpBAnRqKgIAkiIPIA5eBEAgCCEGIA8hDgsgCEEBaiEIDAELCyAJIA1BAXRqIAY7AQAgDUECdCIGIAdqIA4gBiAKaioCAJI4AgAgDUEBaiENDAELCyAEIQYgByEEIAYhByALQQFqIQsMAQsLQQEhAANAIABBO0gEQCAAIAwgBCAAQQJ0aioCACAEIAxBAnRqKgIAXhshDCAAQQFqIQAMAQsLIAUgAUEBa0ECdGogDDYCACABQQJrIQADQCAAQQBOBEAgBSAAQQJ0aiADIABBAWpBO2wgDGpBAXRqLgEAIgw2AgAgAEEBayEADAELCwsL+g8BAEGOCAvyD/A/br+IGk87mzw1M/upPfbvP13c2JwTYHG8YYB3Pprs7z/RZocQel6QvIV/bugV4+8/E/ZnNVLSjDx0hRXTsNnvP/qO+SOAzou83vbdKWvQ7z9hyOZhTvdgPMibdRhFx+8/mdMzW+SjkDyD88bKPr7vP217g12mmpc8D4n5bFi17z/87/2SGrWOPPdHciuSrO8/0ZwvcD2+Pjyi0dMy7KPvPwtukIk0A2q8G9P+r2ab7z8OvS8qUlaVvFFbEtABk+8/VepOjO+AULzMMWzAvYrvPxb01bkjyZG84C2prpqC7z+vVVzp49OAPFGOpciYeu8/SJOl6hUbgLx7UX08uHLvPz0y3lXwH4+86o2MOPlq7z+/UxM/jImLPHXLb+tbY+8/JusRdpzZlrzUXASE4FvvP2AvOj737Jo8qrloMYdU7z+dOIbLguePvB3Z/CJQTe8/jcOmREFvijzWjGKIO0bvP30E5LAFeoA8ltx9kUk/7z+UqKjj/Y6WPDhidW56OO8/fUh08hhehzw/prJPzjHvP/LnH5grR4A83XziZUUr7z9eCHE/e7iWvIFj9eHfJO8/MasJbeH3gjzh3h/1nR7vP/q/bxqbIT28kNna0H8Y7z+0CgxygjeLPAsD5KaFEu8/j8vOiZIUbjxWLz6prwzvP7arsE11TYM8FbcxCv4G7z9MdKziAUKGPDHYTPxwAe8/SvjTXTndjzz/FmSyCPzuPwRbjjuAo4a88Z+SX8X27j9oUEvM7UqSvMupOjen8e4/ji1RG/gHmbxm2AVtruzuP9I2lD7o0XG895/lNNvn7j8VG86zGRmZvOWoE8Mt4+4/bUwqp0ifhTwiNBJMpt7uP4ppKHpgEpO8HICsBEXa7j9biRdIj6dYvCou9yEK1u4/G5pJZ5ssfLyXqFDZ9dHuPxGswmDtY0M8LYlhYAjO7j/vZAY7CWaWPFcAHe1Byu4/eQOh2uHMbjzQPMG1osbuPzASDz+O/5M83tPX8CrD7j+wr3q7zpB2PCcqNtXav+4/d+BU670dkzwN3f2ZsrzuP46jcQA0lI+8pyyddrK57j9Jo5PczN6HvEJmz6Latu4/XzgPvcbeeLyCT51WK7TuP/Zce+xGEoa8D5JdyqSx7j+O1/0YBTWTPNontTZHr+4/BZuKL7eYezz9x5fUEq3uPwlUHOLhY5A8KVRI3Qer7j/qxhlQhcc0PLdGWYomqe4/NcBkK+YylDxIIa0Vb6fuP592mWFK5Iy8Cdx2ueGl7j+oTe87xTOMvIVVOrB+pO4/rukriXhThLwgw8w0RqPuP1hYVnjdzpO8JSJVgjii7j9kGX6AqhBXPHOpTNRVoe4/KCJev++zk7zNO39mnqDuP4K5NIetEmq8v9oLdRKg7j/uqW2472djvC8aZTyyn+4/UYjgVD3cgLyElFH5fZ/uP88+Wn5kH3i8dF/s6HWf7j+wfYvASu6GvHSBpUian+4/iuZVHjIZhrzJZ0JW65/uP9PUCV7LnJA8P13eT2mg7j8dpU253DJ7vIcB63MUoe4/a8BnVP3slDwywTAB7aHuP1Vs1qvh62U8Yk7PNvOi7j9Cz7MvxaGIvBIaPlQnpO4/NDc78bZpk7wTzkyZiaXuPx7/GTqEXoC8rccjRhqn7j9uV3LYUNSUvO2SRJvZqO4/AIoOW2etkDyZZorZx6ruP7Tq8MEvt40826AqQuWs7j//58WcYLZlvIxEtRYyr+4/RF/zWYP2ezw2dxWZrrHuP4M9HqcfCZO8xv+RC1u07j8pHmyLuKldvOXFzbA3t+4/WbmQfPkjbLwPUsjLRLruP6r59CJDQ5K8UE7en4K97j9LjmbXbMqFvLoHynDxwO4/J86RK/yvcTyQ8KOCkcTuP7tzCuE10m08IyPjGWPI7j9jImIiBMWHvGXlXXtmzO4/1THi44YcizwzLUrsm9DuPxW7vNPRu5G8XSU+sgPV7j/SMe6cMcyQPFizMBOe2e4/s1pzboRphDy//XlVa97uP7SdjpfN34K8evPTv2vj7j+HM8uSdxqMPK3TWpmf6O4/+tnRSo97kLxmto0pB+7uP7qu3FbZw1W8+xVPuKLz7j9A9qY9DqSQvDpZ5Y1y+e4/NJOtOPTWaLxHXvvydv/uPzWKWGvi7pG8SgahMLAF7z/N3V8K1/90PNLBS5AeDO8/rJiS+vu9kbwJHtdbwhLvP7MMrzCubnM8nFKF3ZsZ7z+U/Z9cMuOOPHrQ/1+rIO8/rFkJ0Y/ghDxL0Vcu8SfvP2caTjivzWM8tecGlG0v7z9oGZJsLGtnPGmQ79wgN+8/0rXMgxiKgLz6w11VCz/vP2/6/z9drY+8fIkHSi1H7z9JqXU4rg2QvPKJDQiHT+8/pwc9poWjdDyHpPvcGFjvPw8iQCCekYK8mIPJFuNg7z+sksHVUFqOPIUy2wPmae8/S2sBrFk6hDxgtAHzIXPvPx8+tAch1YK8X5t7M5d87z/JDUc7uSqJvCmh9RRGhu8/04g6YAS2dDz2P4vnLpDvP3FynVHsxYM8g0zH+1Ga7z/wkdOPEvePvNqQpKKvpO8/fXQj4piujbzxZ44tSK/vPwggqkG8w448J1ph7hu67z8y66nDlCuEPJe6azcrxe8/7oXRMalkijxARW5bdtDvP+3jO+S6N468FL6crf3b7z+dzZFNO4l3PNiQnoHB5+8/icxgQcEFUzzxcY8rwvPvPw==';

interface Kernel {
  mem: WebAssembly.Memory;
  gemm: (w: number, x: number, out: number, rows: number, cols: number, bias: number, n: number, xStride: number, outStride: number) => void;
  gru: (xw: number, Tmax: number, dirOff: number, B: number, lens: number, u: number, brec: number, reverse: number, out: number, outOff: number, H: number, UH: number) => void;
  viterbi: (lg: number, T: number, trans: number, back: number, sc: number, path: number) => void;
}

function loadKernel(): Kernel | null {
  try {
    if (typeof WebAssembly === 'undefined') return null;
    const bin = typeof atob === 'function' ? Uint8Array.from(atob(LAC_WASM), (c) => c.charCodeAt(0)) : new Uint8Array((globalThis as any).Buffer.from(LAC_WASM, 'base64'));
    const inst = new WebAssembly.Instance(new WebAssembly.Module(bin), { env: { abort: () => { throw new Error('wasm abort'); } } });
    const e = inst.exports as any;
    return { mem: e.memory, gemm: e.gemm, gru: e.gru, viterbi: e.viterbi };
  } catch {
    return null; // không hỗ trợ SIMD -> dùng bản JS
  }
}


function lines(s: string): string[] {
  return s.replace(/^\ufeff/, '').split(/\r\n|\n|\r/);
}

const BASE = 1 << 20; // vùng nhớ JS quản lý bắt đầu từ 1 MiB (phía dưới dành cho dữ liệu tĩnh của wasm)
const BATCH_CHARS = 1024; // số ô (câu × độ dài lớn nhất) tối đa mỗi lô
const BATCH_MAX = 64;

export class LacModel {
  private emb: Float32Array;
  private w1: Float32Array[];
  private u1: Float32Array[];
  private b1: Float32Array[];
  private w2: Float32Array[];
  private u2: Float32Array[];
  private b2: Float32Array[];
  private fcT: Float32Array; // [TAGS][256]
  private fcb: Float32Array;
  private trans: Float32Array; // [prev][cur]
  private ch2id = new Map<number, number>();
  private oov: number;
  private id2label: string[] = [];
  readonly titles = new Set<string>();
  /** Chiếu đầu vào lớp 1 chỉ phụ thuộc id chữ: nhớ lại cho mỗi chữ đã gặp (2 chiều × 384). */
  private xw1Cache = new Map<number, Float32Array>();

  constructor(f: LacFiles, opts: { simd?: boolean } = {}) {
    const raw = new Float32Array(f.weights);
    let off = 0;
    const take = (n: number) => {
      const a = raw.subarray(off, off + n);
      off += n;
      return a;
    };
    this.emb = take(7452672);
    this.w1 = [take(G * EMB), take(G * EMB)];
    this.u1 = [take(G * HID), take(G * HID)];
    this.b1 = [take(2 * G), take(2 * G)];
    this.w2 = [take(G * 256), take(G * 256)];
    this.u2 = [take(G * HID), take(G * HID)];
    this.b2 = [take(2 * G), take(2 * G)];
    const fc = take(256 * TAGS); // [256][TAGS]
    this.fcT = new Float32Array(TAGS * 256);
    for (let j = 0; j < 256; j++) for (let c = 0; c < TAGS; c++) this.fcT[c * 256 + j] = fc[j * TAGS + c];
    this.fcb = take(TAGS);
    this.trans = take(TAGS * TAGS);
    if (off !== raw.length) throw new Error(`LAC weights size mismatch ${off}/${raw.length}`);

    const word2id = new Map<string, number>();
    for (const line of lines(f.word)) {
      const p = line.indexOf('\t');
      if (p >= 0) word2id.set(line.slice(p + 1), parseInt(line.slice(0, p), 10));
    }
    this.oov = word2id.get('OOV') ?? 0;
    for (const line of lines(f.tag)) {
      const p = line.indexOf('\t');
      if (p >= 0) this.id2label[parseInt(line.slice(0, p), 10)] = line.slice(p + 1);
    }
    for (const [w, i] of word2id) {
      const cps = [...w];
      if (cps.length === 1) this.ch2id.set(cps[0].codePointAt(0)!, i);
    }
    for (const line of lines(f.q2b)) {
      const p = line.indexOf('\t');
      if (p < 0) continue;
      const a = [...line.slice(0, p)], b = line.slice(p + 1);
      if (a.length === 1 && [...b].length === 1) this.ch2id.set(a[0].codePointAt(0)!, word2id.get(b) ?? this.oov);
    }
    for (const line of lines(f.nhanxung)) {
      const p = line.indexOf('=');
      if (p >= 0) this.titles.add(line.slice(0, p));
    }
    if (opts.simd !== false) this.initKernel();
  }

  // ------------------------------------------------------------------ WebAssembly SIMD
  private k: Kernel | null = null;
  /** vị trí (byte) trong bộ nhớ wasm */
  private P = { w1: [0, 0], u1: [0, 0], w2: [0, 0], u2: [0, 0], bi1: [0, 0], br1: [0, 0], bi2: [0, 0], br2: [0, 0], fcT: 0, fcb: 0, trans: 0, emb: 0, tmp: 0, scratch: 0 };
  private capBytes = 0;

  get simd(): boolean {
    return !!this.k;
  }

  private initKernel() {
    const k = loadKernel();
    if (!k) return;
    const parts: [Float32Array, number][] = [];
    let at = BASE;
    const put = (a: Float32Array) => {
      const o = at;
      parts.push([a, o]);
      at += Math.ceil(a.length / 4) * 16;
      return o;
    };
    const P = this.P;
    for (let d = 0; d < 2; d++) {
      P.w1[d] = put(this.w1[d]);
      P.u1[d] = put(this.u1[d]);
      P.w2[d] = put(this.w2[d]);
      P.u2[d] = put(this.u2[d]);
      P.bi1[d] = put(this.b1[d].subarray(0, G));
      P.br1[d] = put(this.b1[d].subarray(G, 2 * G));
      P.bi2[d] = put(this.b2[d].subarray(0, G));
      P.br2[d] = put(this.b2[d].subarray(G, 2 * G));
    }
    P.fcT = put(this.fcT);
    P.fcb = put(this.fcb);
    P.trans = put(this.trans);
    P.emb = put(new Float32Array(EMB));
    P.tmp = put(new Float32Array(2 * G));
    P.scratch = at;
    this.k = k;
    this.grow(at + 4 * 1024 * 1024);
    const F = new Float32Array(k.mem.buffer);
    for (const [a, o] of parts) F.set(a, o >> 2);
  }

  private grow(bytes: number) {
    const mem = this.k!.mem;
    const need = Math.ceil(bytes / 65536) - mem.buffer.byteLength / 65536;
    if (need > 0) mem.grow(need);
    this.capBytes = mem.buffer.byteLength;
  }

  private xw1Simd(id: number): Float32Array {
    let v = this.xw1Cache.get(id);
    if (v) return v;
    const k = this.k!, P = this.P;
    new Float32Array(k.mem.buffer, P.emb, EMB).set(this.emb.subarray(id * EMB, id * EMB + EMB));
    v = new Float32Array(2 * G);
    for (let d = 0; d < 2; d++) {
      k.gemm(P.w1[d], P.emb, P.tmp, G, EMB, P.bi1[d], 1, EMB, G);
      v.set(new Float32Array(k.mem.buffer, P.tmp, G), d * G);
    }
    if (this.xw1Cache.size > 8000) this.xw1Cache.clear();
    this.xw1Cache.set(id, v);
    return v;
  }

  /** Nhãn của một lô câu (độ dài giảm dần). */
  private labelBatch(sents: number[][]): Int32Array[] {
    const k = this.k!, P = this.P;
    const B = sents.length, Tmax = sents[0].length;
    // bố trí vùng tạm
    let at = P.scratch;
    const take = (bytes: number) => {
      const o = at;
      at += Math.ceil(bytes / 16) * 16;
      return o;
    };
    const lens = take(B * 4), H = take(B * 512), UH = take(B * 1536);
    const xw = take(B * Tmax * 768 * 4), h1 = take(B * Tmax * 1024), xw2 = take(B * Tmax * 768 * 4), h2 = take(B * Tmax * 1024);
    const lg = take(B * Tmax * TAGS * 4), back = take(Tmax * TAGS * 2), sc = take(2 * TAGS * 4), path = take(Tmax * 4);
    if (at > this.capBytes) this.grow(at + 1024 * 1024);
    for (const s of sents) for (const id of s) this.xw1Simd(id); // có thể gọi gemm, không làm đổi bố cục
    const F = new Float32Array(k.mem.buffer);
    const I = new Int32Array(k.mem.buffer);
    for (let b = 0; b < B; b++) {
      const s = sents[b];
      I[(lens >> 2) + b] = s.length;
      const base = (xw >> 2) + b * Tmax * 768;
      for (let t = 0; t < s.length; t++) F.set(this.xw1Cache.get(s[t])!, base + t * 768);
    }
    k.gru(xw, Tmax, 0, B, lens, P.u1[0], P.br1[0], 0, h1, 0, H, UH);
    k.gru(xw, Tmax, G, B, lens, P.u1[1], P.br1[1], 1, h1, HID, H, UH);
    for (let b = 0; b < B; b++) {
      const L = sents[b].length;
      for (let d = 0; d < 2; d++) k.gemm(P.w2[d], h1 + b * Tmax * 1024, xw2 + (b * Tmax * 768 + d * G) * 4, G, 256, P.bi2[d], L, 256, 768);
    }
    k.gru(xw2, Tmax, 0, B, lens, P.u2[0], P.br2[0], 0, h2, 0, H, UH);
    k.gru(xw2, Tmax, G, B, lens, P.u2[1], P.br2[1], 1, h2, HID, H, UH);
    const out: Int32Array[] = [];
    for (let b = 0; b < B; b++) {
      const L = sents[b].length;
      const lgb = lg + b * Tmax * TAGS * 4;
      k.gemm(P.fcT, h2 + b * Tmax * 1024, lgb, TAGS, 256, P.fcb, L, 256, TAGS);
      k.viterbi(lgb, L, P.trans, back, sc, path);
      out.push(new Int32Array(k.mem.buffer, path, L).slice());
    }
    return out;
  }

  /** Nhãn cho nhiều câu: gom lô theo độ dài (kết quả từng câu không phụ thuộc cách gom). */
  labelsMany(texts: string[]): string[][] {
    const ids = texts.map((t) => Array.from(t, (c) => this.ch2id.get(c.codePointAt(0)!) ?? this.oov));
    const res: string[][] = new Array(texts.length);
    if (!this.k) {
      texts.forEach((t, i) => (res[i] = this.labels(t)));
      return res;
    }
    const order = texts.map((_, i) => i).filter((i) => ids[i].length).sort((a, b) => ids[b].length - ids[a].length);
    for (let i = 0; i < texts.length; i++) if (!ids[i].length) res[i] = [];
    for (let s = 0; s < order.length; ) {
      const Tmax = ids[order[s]].length;
      let e = s + 1;
      while (e < order.length && e - s < BATCH_MAX && (e - s + 1) * Tmax <= BATCH_CHARS) e++;
      const idx = order.slice(s, e);
      const paths = this.labelBatch(idx.map((i) => ids[i]));
      idx.forEach((i, j) => (res[i] = Array.from(paths[j], (p) => this.id2label[p] ?? 'n-B')));
      s = e;
    }
    return res;
  }

  /** xw = emb[id] · W1ᵀ + b_in cho cả 2 chiều (float32 như NumPy). */
  private xw1(id: number): Float32Array {
    let v = this.xw1Cache.get(id);
    if (v) return v;
    v = new Float32Array(2 * G);
    const eo = id * EMB;
    for (let d = 0; d < 2; d++) {
      const w = this.w1[d], b = this.b1[d];
      for (let g = 0; g < G; g++) {
        let acc = 0;
        const wo = g * EMB;
        for (let i = 0; i < EMB; i++) acc += this.emb[eo + i] * w[wo + i];
        v[d * G + g] = f32(f32(acc) + b[g]);
      }
    }
    if (this.xw1Cache.size > 8000) this.xw1Cache.clear();
    this.xw1Cache.set(id, v);
    return v;
  }

  /**
   * Một chiều GRU. xw: [T][G] (đã cộng bias đầu vào), viết h vào out[t*256 + outOff ..].
   * Công thức đúng như vbook_lac._gru_fwd: z, r, h~ = tanh(xw_h + r*(U_h h + b_h)), h = z*h + (1-z)*h~.
   */
  private gru(xw: Float32Array, xwStride: number, xwOff: number, T: number, u: Float32Array, b: Float32Array, reverse: boolean, out: Float32Array, outOff: number) {
    const h = new Float32Array(HID);
    const uh = new Float32Array(G);
    for (let s = 0; s < T; s++) {
      const t = reverse ? T - 1 - s : s;
      for (let g = 0; g < G; g++) {
        let acc = 0;
        const uo = g * HID;
        for (let k = 0; k < HID; k++) acc += h[k] * u[uo + k];
        uh[g] = acc;
      }
      const xo = t * xwStride + xwOff;
      for (let k = 0; k < HID; k++) {
        const z = f32(sigmoid(f32(f32(xw[xo + k] + uh[k]) + b[G + k])));
        const r = f32(sigmoid(f32(f32(xw[xo + HID + k] + uh[HID + k]) + b[G + HID + k])));
        const c = f32(Math.tanh(f32(xw[xo + 2 * HID + k] + f32(r * f32(uh[2 * HID + k] + b[G + 2 * HID + k])))));
        h[k] = f32(f32(z * h[k]) + f32(f32(1 - z) * c));
      }
      out.set(h, t * 256 + outOff);
    }
  }

  /** Nhãn từng ký tự của một câu. */
  labels(text: string): string[] {
    const chars = [...text];
    const T = chars.length;
    if (!T) return [];
    return this.viterbi(this.logitsJs(chars), T);
  }

  private logitsJs(chars: string[]): Float32Array {
    const T = chars.length;
    // lớp 1: chiếu đầu vào lấy từ bộ nhớ theo id chữ
    const xw = new Float32Array(T * 2 * G);
    for (let t = 0; t < T; t++) xw.set(this.xw1(this.ch2id.get(chars[t].codePointAt(0)!) ?? this.oov), t * 2 * G);
    const h1 = new Float32Array(T * 256);
    this.gru(xw, 2 * G, 0, T, this.u1[0], this.b1[0], false, h1, 0);
    this.gru(xw, 2 * G, G, T, this.u1[1], this.b1[1], true, h1, HID);
    // lớp 2: chiếu đầu vào từ h1 (256 chiều)
    const xw2 = new Float32Array(T * 2 * G);
    for (let d = 0; d < 2; d++) {
      const w = this.w2[d], b = this.b2[d];
      for (let t = 0; t < T; t++) {
        const xo = t * 256;
        for (let g = 0; g < G; g++) {
          let acc = 0;
          const wo = g * 256;
          for (let i = 0; i < 256; i++) acc += h1[xo + i] * w[wo + i];
          xw2[t * 2 * G + d * G + g] = f32(f32(acc) + b[g]);
        }
      }
    }
    const h2 = new Float32Array(T * 256);
    this.gru(xw2, 2 * G, 0, T, this.u2[0], this.b2[0], false, h2, 0);
    this.gru(xw2, 2 * G, G, T, this.u2[1], this.b2[1], true, h2, HID);
    // FC
    const logits = new Float32Array(T * TAGS);
    for (let t = 0; t < T; t++) {
      const ho = t * 256;
      for (let c = 0; c < TAGS; c++) {
        let acc = 0;
        const fo = c * 256;
        for (let j = 0; j < 256; j++) acc += h2[ho + j] * this.fcT[fo + j];
        logits[t * TAGS + c] = f32(f32(acc) + this.fcb[c]);
      }
    }
    return logits;
  }

  /** CRF Viterbi (argmax lấy chỉ số đầu tiên khi bằng nhau, như np.argmax) */
  private viterbi(logits: Float32Array, T: number): string[] {
    const score = logits.slice(0, TAGS);
    const back = new Int16Array(T * TAGS);
    const next = new Float32Array(TAGS);
    for (let t = 1; t < T; t++) {
      for (let c = 0; c < TAGS; c++) {
        let best = -Infinity, bi = 0;
        for (let p = 0; p < TAGS; p++) {
          const v = f32(score[p] + this.trans[p * TAGS + c]);
          if (v > best) {
            best = v;
            bi = p;
          }
        }
        back[t * TAGS + c] = bi;
        next[c] = f32(best + logits[t * TAGS + c]);
      }
      score.set(next);
    }
    const path = new Int16Array(T);
    let bi = 0;
    for (let c = 1; c < TAGS; c++) if (score[c] > score[bi]) bi = c;
    path[T - 1] = bi;
    for (let t = T - 2; t >= 0; t--) path[t] = back[(t + 1) * TAGS + path[t + 1]];
    return Array.from(path, (p) => this.id2label[p] ?? 'n-B');
  }

  /** Gộp nhãn thành cụm (vbook_lac._group). */
  static group(text: string, labs: string[]): [string, string][] {
    const out: [string, string][] = [];
    let cur = '', kind = '';
    const chars = [...text];
    for (let i = 0; i < chars.length; i++) {
      const tg = labs[i];
      const k = tg.includes('-') ? tg.slice(0, tg.lastIndexOf('-')) : tg;
      if (tg.endsWith('-I') && cur) cur += chars[i];
      else {
        if (cur) out.push([cur, kind]);
        cur = chars[i];
        kind = k;
      }
    }
    if (cur) out.push([cur, kind]);
    return out;
  }

  /** Các cụm PER/LOC/ORG/TIME theo đúng cách vbook tách câu (vbook_lac.tag_text). */
  tagText(text: string): [string, string][] {
    const sents: string[] = [];
    let buf = '';
    for (const ch of text) {
      buf += ch;
      if (SENT_SPLIT.has(ch)) {
        sents.push(buf);
        buf = '';
      }
    }
    if (buf) sents.push(buf);
    const out: [string, string][] = [];
    const labs = this.labelsMany(sents);
    for (let i = 0; i < sents.length; i++) {
      const s = sents[i];
      if (!s) continue;
      for (const [w0, kind] of LacModel.group(s, labs[i])) {
        const w = w0.trim();
        if (w && KEEP.has(kind)) out.push([w, kind]);
      }
    }
    return out;
  }
}

/** Python str.strip() (khoảng trắng Unicode) */
const pyStrip = (s: string) => s.replace(/^\s+|\s+$/gu, '');

/** Một chương -> {cụm: {loại: số lần}} (vbook_lac.tag_chapter). `body` = nguyên văn đã xoá rác. */
export function tagChapter(m: LacModel, body: string[], maxLen = STORE_MAX_LEN): ChapterEnts {
  const ls = body.map(pyStrip).filter(Boolean);
  if (!ls.length) return {};
  const found: ChapterEnts = {};
  for (const [w0, kind] of m.tagText(ls.join('\n'))) {
    const w = pyStrip(w0);
    if (!w || [...w].length > maxLen || !HAN_RE.test(w)) continue;
    if (m.titles.has(w)) continue;
    const d = (found[w] ||= {});
    d[kind] = (d[kind] || 0) + 1;
  }
  return found;
}
