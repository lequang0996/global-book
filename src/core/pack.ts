/**
 * Tài nguyên đóng gói trên GitHub (repo công khai lequang0996/fwsandroid, thư mục global-book/_res; thư mục bắt đầu bằng "_"
 * nên GitHub Pages (Jekyll) không xuất bản, không tính vào giới hạn 1 GB của trang): từ điển, model NER / HachimiMT / giọng AI, cấu hình.
 * Mọi file được mã hoá AES-GCM 256 bằng khoá PACK (cố định, KHÔNG đổi giữa các bản build) và chia phần ≤ 19 MiB
 * (git ≤ 100 MB; jsDelivr ≤ 20 MB để làm CDN dự phòng). Đóng gói bằng `scripts/publish-res.mjs`.
 * Định dạng một phần: "GBP1" + 12 byte IV + bản mã (kèm tag 16 byte). manifest.bin: một phần duy nhất, nội dung JSON (`PackManifest`).
 * Khoá nằm trong app nên đây là lớp che giấu (không ai tải về đọc thẳng được), không chống người dịch ngược app.
 * Code Android (VoiceStore.java) giải mã cùng định dạng bằng cùng khoá.
 */
export const PACK_BASES = [
  'https://raw.githubusercontent.com/lequang0996/fwsandroid/main/global-book/_res/',
  'https://cdn.jsdelivr.net/gh/lequang0996/fwsandroid@main/global-book/_res/',
];
// khoá = K xor X (không để nguyên khoá trong bundle)
const K = [98,97,153,120,107,186,140,230,13,166,25,140,193,57,236,27,86,231,182,107,24,67,30,197,138,191,95,103,26,157,226,114];
const X = [194,29,81,69,61,91,195,39,171,20,24,163,20,216,104,134,28,173,97,56,217,135,81,132,209,94,205,70,159,207,21,35];
export const packKeyBytes = () => new Uint8Array(K.map((v, i) => v ^ X[i]));

const MAGIC = [0x47, 0x42, 0x50, 0x31]; // "GBP1"
let keyP: Promise<CryptoKey> | null = null;
const key = () => (keyP ||= crypto.subtle.importKey('raw', packKeyBytes(), 'AES-GCM', false, ['decrypt']));

/** Giải mã một phần đã tải. */
export async function openPart(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const u = new Uint8Array(buf);
  if (u.length < 32 || MAGIC.some((b, i) => u[i] !== b)) throw new Error('PACK_FORMAT');
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(4, 16) }, await key(), u.subarray(16));
}

export interface PackPart {
  /** tên file trong _res/ (băm nội dung) */
  p: string;
  /** số byte của phần (đã mã hoá) */
  n: number;
}
export interface PackFile {
  name: string;
  /** băm nội dung gốc: dùng làm id / phiên bản (đổi nội dung thì app tải lại) */
  id: string;
  updated: string;
  /** số byte nội dung gốc */
  size: number;
  parts: PackPart[];
}
export interface PackManifest {
  v: 1;
  at: string;
  dicts: PackFile[];
  ner: PackFile[];
  config: { files: Record<string, string>; version: string };
}

/** Đọc manifest.bin (thử lần lượt các nguồn; không lấy bản cache cũ). */
export async function fetchPackManifest(get: (url: string) => Promise<ArrayBuffer>): Promise<PackManifest> {
  let last: unknown;
  for (const base of PACK_BASES) {
    try {
      const plain = await openPart(await get(`${base}manifest.bin?t=${Date.now()}`));
      const m = JSON.parse(new TextDecoder().decode(plain)) as PackManifest;
      if (m.v !== 1) throw new Error('PACK_VERSION');
      return m;
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error('PACK_MANIFEST');
}
