// Thêm các mẫu xoá rác chung trong tools/junk_rules.json vào regex_rules.json trên Drive (action configAppend của Apps Script).
// Chạy trên GitHub Actions bằng secret GB_PROXY_URL / GB_PROXY_TOKEN (không in địa chỉ / token). Apps Script bỏ qua mẫu đã có
// (so theo pattern), nên chạy lại mỗi lần build không thêm trùng.
import { readFileSync } from 'node:fs';
const URL_ = process.env.GB_PROXY_URL;
const TOKEN = process.env.GB_PROXY_TOKEN;
if (!URL_ || !TOKEN) {
  console.log('Thiếu GB_PROXY_URL / GB_PROXY_TOKEN: bỏ qua');
  process.exit(0);
}
const entries = JSON.parse(readFileSync(new URL('../tools/junk_rules.json', import.meta.url), 'utf8'));
for (const e of entries) new RegExp(e.pattern, 'gimu'); // mẫu hỏng thì dừng trước khi gửi
const r = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ t: TOKEN, a: 'configAppend', file: 'regex_rules.json', entries }), redirect: 'follow' });
const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
if (!j.ok) {
  console.log(`::warning::configAppend lỗi: ${j.error}`);
  process.exit(0);
}
console.log(`Mẫu xoá rác chung: thêm ${j.data.added} / ${entries.length} (còn lại đã có trên Drive)`);
