/**
 * Bộ tách từ của HachimiMT (Marian zh→vi): SentencePiece BPE (source.spm) + bảng vocab chung.
 * Viết lại trong app (không dùng thư viện): chuẩn hoá NFKC, thêm "▁" đầu câu, ghép cặp theo điểm của piece.
 * Kết quả phải giống hệt MarianTokenizer của transformers (đã so trên 600 câu Thanh Sơn).
 */
export interface TokJson {
  pieces: [string, number, number][]; // piece, điểm, loại (0 thường, 1 unk, 2 điều khiển)
  vocab: Record<string, number>;
  unk: number;
  eos: number;
  pad: number;
  layers: number;
  heads: number;
  dim: number;
}

const ENC = new TextEncoder();
const DEC = new TextDecoder();

export class MarianTokenizer {
  private score = new Map<string, number>();
  private inv: string[] = [];
  constructor(readonly j: TokJson) {
    for (const [p, s, t] of j.pieces) if (t === 0) this.score.set(p, s);
    for (const [p, id] of Object.entries(j.vocab)) this.inv[id] = p;
  }

  private normalize(s: string): string {
    return s.normalize('NFKC').replace(/[\s\u3000]+/g, ' ').trim();
  }

  pieces(text: string): string[] {
    const s = this.normalize(text);
    if (!s) return [];
    const sym = [...('▁' + s.replace(/ /g, '▁'))];
    // ghép BPE: mỗi lượt ghép cặp kề nhau có điểm cao nhất (bằng điểm thì cặp bên trái)
    for (;;) {
      let best = -Infinity;
      let at = -1;
      for (let i = 0; i + 1 < sym.length; i++) {
        const sc = this.score.get(sym[i] + sym[i + 1]);
        if (sc !== undefined && sc > best) {
          best = sc;
          at = i;
        }
      }
      if (at < 0) break;
      sym.splice(at, 2, sym[at] + sym[at + 1]);
    }
    return sym;
  }

  encode(text: string): number[] {
    const ids: number[] = [];
    for (const p of this.pieces(text)) {
      const id = this.j.vocab[p];
      if (id !== undefined) ids.push(id);
      else
        // chữ hiếm không có trong bảng (筊): tách thành các byte UTF-8 <0xE7>… như SentencePiece (byte fallback)
        for (const b of ENC.encode(p)) ids.push(this.j.vocab[`<0x${b.toString(16).toUpperCase().padStart(2, '0')}>`] ?? this.j.unk);
    }
    ids.push(this.j.eos);
    return ids;
  }

  decode(ids: number[]): string {
    let out = '';
    let bytes: number[] = [];
    const flush = () => {
      if (bytes.length) out += DEC.decode(new Uint8Array(bytes));
      bytes = [];
    };
    for (const id of ids) {
      if (id === this.j.eos || id === this.j.pad || id === this.j.unk) continue;
      const p = this.inv[id] ?? '';
      const m = /^<0x([0-9A-F]{2})>$/.exec(p);
      if (m) bytes.push(parseInt(m[1], 16));
      else {
        flush();
        out += p;
      }
    }
    flush();
    return out.replace(/▁/g, ' ').trim();
  }
}
