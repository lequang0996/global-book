/** atob / btoa / Intl.NumberFormat tối thiểu cho QuickJS (linkedom cần khi nạp). Phải được import trước linkedom. */
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const g = globalThis as any;
if (typeof g.atob !== 'function') {
  g.atob = (s: string) => {
    s = String(s).replace(/[\s=]+/g, '');
    let out = '';
    let buf = 0;
    let bits = 0;
    for (let i = 0; i < s.length; i++) {
      const v = A.indexOf(s[i]);
      if (v < 0) continue;
      buf = (buf << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out += String.fromCharCode((buf >> bits) & 0xff);
      }
    }
    return out;
  };
  g.btoa = (s: string) => {
    let out = '';
    for (let i = 0; i < s.length; i += 3) {
      const a = s.charCodeAt(i);
      const b = s.charCodeAt(i + 1);
      const c = s.charCodeAt(i + 2);
      const n = (a << 16) | ((b || 0) << 8) | (c || 0);
      out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (i + 1 < s.length ? A[(n >> 6) & 63] : '=') + (i + 2 < s.length ? A[n & 63] : '=');
    }
    return out;
  };
}
if (typeof g.Intl !== 'object') {
  // linkedom (phần CSS) chỉ dùng NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 6 }).format
  g.Intl = {
    NumberFormat: class {
      format(v: number) {
        return String(Number(v.toFixed(6)));
      }
    },
  };
}
export {};
