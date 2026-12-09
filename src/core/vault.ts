/**
 * Mã hoá dữ liệu tải về khi lưu trên máy (từ điển QT, model NER): AES-GCM 256, khoá dẫn xuất từ một bí mật CỐ ĐỊNH của app
 * (không được đổi giữa các bản build, nếu không bản cập nhật sẽ không đọc được dữ liệu đã tải). Dữ liệu trong IndexedDB không còn đọc được dưới dạng văn bản/file gốc; chỉ app giải mã khi dùng.
 * (Khoá nằm trong app nên đây là lớp che giấu, không chống được người dịch ngược app.)
 * Định dạng: "GBV1" + 1 byte loại (0 = chuỗi, 1 = nhị phân) + 12 byte IV + bản mã. Dữ liệu cũ chưa mã hoá vẫn đọc được.
 * Dùng được cả trong worker.
 */
const MAGIC = [0x47, 0x42, 0x56, 0x31]; // "GBV1"
const SECRET = 'gb-vault-v2|com.fws.globalbook|7f3c9a51e2d84b06a9c1f5e83d2b7a64';

let keyP: Promise<CryptoKey> | null = null;
function key(): Promise<CryptoKey> {
  if (!keyP) {
    keyP = (async () => {
      const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(SECRET));
      return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    })();
  }
  return keyP;
}

export function isSealed(v: unknown): v is ArrayBuffer {
  if (!(v instanceof ArrayBuffer) || v.byteLength < 17) return false;
  const h = new Uint8Array(v, 0, 4);
  return MAGIC.every((b, i) => h[i] === b);
}

/** Mã hoá chuỗi hoặc dữ liệu nhị phân. */
export async function seal(data: string | ArrayBuffer): Promise<ArrayBuffer> {
  const text = typeof data === 'string';
  const plain = text ? new TextEncoder().encode(data) : new Uint8Array(data);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), plain));
  const out = new Uint8Array(17 + enc.length);
  out.set(MAGIC, 0);
  out[4] = text ? 0 : 1;
  out.set(iv, 5);
  out.set(enc, 17);
  return out.buffer;
}

/** Giải mã; dữ liệu cũ chưa mã hoá trả về nguyên trạng. */
export async function unseal(v: unknown): Promise<string | ArrayBuffer | null> {
  if (v == null) return null;
  if (!isSealed(v)) return v as string | ArrayBuffer;
  const u = new Uint8Array(v);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(5, 17) }, await key(), u.subarray(17));
  } catch {
    throw new Error('VAULT_DECRYPT'); // khoá không khớp (dữ liệu của bản cũ) -> resources.ts tải lại
  }
  return u[4] === 0 ? new TextDecoder().decode(plain) : plain;
}

export async function unsealText(v: unknown): Promise<string> {
  const r = await unseal(v);
  return typeof r === 'string' ? r : r ? new TextDecoder().decode(r) : '';
}

export async function unsealBin(v: unknown): Promise<ArrayBuffer | null> {
  const r = await unseal(v);
  return r instanceof ArrayBuffer ? r : typeof r === 'string' ? (new TextEncoder().encode(r).buffer as ArrayBuffer) : null;
}
