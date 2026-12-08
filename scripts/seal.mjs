// Niêm phong địa chỉ máy chủ Apps Script + token vào VITE_GB_SEALED (ghi .env.production.local).
// Dùng: GB_PROXY_URL=... GB_PROXY_TOKEN=... node scripts/seal.mjs
import { randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';

const url = (process.env.GB_PROXY_URL || '').trim();
const token = (process.env.GB_PROXY_TOKEN || '').trim();
if (!url) {
  console.warn('[seal] GB_PROXY_URL trống: ứng dụng sẽ chạy không có kho Drive.');
  process.exit(0);
}
const key = randomBytes(32);
const data = Buffer.from(JSON.stringify({ u: url, t: token }), 'utf8');
for (let i = 0; i < data.length; i++) data[i] ^= key[(i * 7 + 3) % key.length];
const sealed = `${key.toString('base64')}.${data.toString('base64')}`;

const file = '.env.production.local';
const prev = existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('VITE_GB_SEALED=')) : [];
writeFileSync(file, [...prev, `VITE_GB_SEALED=${sealed}`].join('\n') + '\n');
console.log('[seal] ok');
