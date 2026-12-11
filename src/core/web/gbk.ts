/**
 * Mã hoá URL theo GBK cho trang cũ (form tìm kiếm của piaotia… nhận từ khoá GBK). TextEncoder chỉ có UTF-8 nên bảng ngược
 * được dựng một lần từ TextDecoder('gbk') (mọi cặp byte 0x81–0xFE × 0x40–0xFE).
 */
let table: Map<string, number> | null = null;

function build(): Map<string, number> {
  const m = new Map<string, number>();
  const dec = new TextDecoder('gbk');
  const pair = new Uint8Array(2);
  for (let a = 0x81; a <= 0xfe; a++)
    for (let b = 0x40; b <= 0xfe; b++) {
      if (b === 0x7f) continue;
      pair[0] = a;
      pair[1] = b;
      const ch = dec.decode(pair);
      if (ch.length === 1 && ch !== '�' && !m.has(ch)) m.set(ch, (a << 8) | b);
    }
  return m;
}

const hex = (n: number) => '%' + n.toString(16).toUpperCase().padStart(2, '0');

/** Như encodeURIComponent nhưng chữ Hán theo GBK; ký tự không có trong GBK bị bỏ. */
export function gbkEncode(s: string): string {
  table ||= build();
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) out += /[A-Za-z0-9\-_.!~*'()]/.test(ch) ? ch : hex(c);
    else {
      const code = table.get(ch);
      if (code != null) out += hex(code >> 8) + hex(code & 0xff);
    }
  }
  return out;
}
