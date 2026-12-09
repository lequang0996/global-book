// Chạy phần EPUB của server/apps-script/Code.gs trên Node (giả lập Utilities của Apps Script).
// Dùng cho dev proxy (ghi vào .devdrive/) và để kiểm thử: cùng một mã với máy chủ thật.
import { readFileSync } from 'node:fs';
import { gzipSync, inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const signed = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));
const toBuf = (arr) => Buffer.from(arr.map((b) => b & 255));

function blob(data, type = '', name = '') {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.isBuffer(data) ? data : toBuf(data);
  const b = {
    getBytes: () => signed(buf),
    getDataAsString: () => buf.toString('utf8'),
    getName: () => name,
    setContentType: (t) => ((type = t), b),
    getContentType: () => type,
    buffer: buf,
  };
  return b;
}

/** Đọc ZIP (không zip64): trả về các blob đã giải nén, có tên đường dẫn. */
function unzipBuf(buf) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('BAD_ZIP');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(off + 26);
    const lxlen = buf.readUInt16LE(off + 28);
    const data = buf.subarray(off + 30 + lnlen + lxlen, off + 30 + lnlen + lxlen + csize);
    out.push(blob(method === 8 ? inflateRawSync(data) : Buffer.from(data), '', name));
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

const Utilities = {
  newBlob: blob,
  gzip: (b) => blob(gzipSync(b.buffer)),
  unzip: (b) => unzipBuf(b.buffer),
  computeDigest: (_alg, s) => signed(createHash('md5').update(String(s), 'utf8').digest()),
  DigestAlgorithm: { MD5: 'MD5' },
  Charset: { UTF_8: 'UTF-8' },
};

const src = readFileSync(new URL('../server/apps-script/Code.gs', import.meta.url), 'utf8');
const names = ['readEpub_', 'setChapter_', 'buildEpub_', 'xhtmlToText_', 'sortedNums_', 'cleanNum_', 'chapterPath_'];
// eslint-disable-next-line no-new-func
const gs = new Function('Utilities', 'PropertiesService', 'DriveApp', `${src}\nreturn { ${names.join(', ')} };`)(Utilities, {}, {});

/** Đọc file EPUB (Buffer hoặc null). */
export function readEpub(buf) {
  return gs.readEpub_(buf ? { getBlob: () => blob(buf) } : null);
}
export const setChapter = (book, number, text, sig) => gs.setChapter_(book, gs.cleanNum_(number), text, sig);
export const chapterSig = (book, number) => (book.src || {})[gs.cleanNum_(number)] || '';
export const buildEpub = (book, title) => gs.buildEpub_(book, title, 'book.epub').buffer;
export const sortedNums = (meta) => gs.sortedNums_(meta);
export function chapterText(book, number) {
  const b = book.files[gs.chapterPath_(gs.cleanNum_(number))];
  return b ? gs.xhtmlToText_(b.getDataAsString()) : null;
}
