// Kiểm tra máy chủ Apps Script (chạy trên GitHub Actions bằng secret GB_PROXY_URL / GB_PROXY_TOKEN; không in địa chỉ/token).
// Đọc: manifest, config. configAppend gửi danh sách rỗng (không đổi file). Token sai phải bị từ chối.
// Truyện không còn gửi lên Drive: các action putChapter/getChapter/findStory phải bị từ chối (UNKNOWN_ACTION).
const URL_ = process.env.GB_PROXY_URL;
const TOKEN = process.env.GB_PROXY_TOKEN;
if (!URL_ || !TOKEN) {
  console.log('::error::Thiếu GB_PROXY_URL / GB_PROXY_TOKEN');
  process.exit(1);
}
async function call(a, body = {}, t = TOKEN) {
  const r = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ t, a, ...body }), redirect: 'follow' });
  const s = await r.text();
  try {
    return JSON.parse(s);
  } catch {
    return { ok: false, error: `không phải JSON (HTTP ${r.status})` };
  }
}
let fail = 0;
const ok = (name, cond, info = '') => {
  console.log(`${cond ? '✔' : '✘'} ${name}${info ? ` — ${info}` : ''}`);
  if (!cond) fail++;
};

const m = await call('manifest');
ok('manifest', m.ok && m.data.dicts.length > 0, m.ok ? `từ điển ${m.data.dicts.length}, NER ${m.data.ner.length}, cấu hình ${m.data.config.length}, giọng đọc ${(m.data.voices || []).map((f) => `${f.name} (${Math.round(f.size / 1048576)} MB)`).join(', ') || 'chưa có'}` : m.error);

const c = await call('config');
const files = c.ok ? Object.keys(c.data.files) : [];
ok('config', c.ok && files.length > 0, c.ok ? `${files.join(', ')} · version ${c.data.version}` : c.error);
if (c.ok && c.data.files['config.json']) {
  const cj = c.data.files['config.json'];
  const real = (cj.match(/AIza[0-9A-Za-z_-]{20,}/g) || []).length;
  const field = /"api_?keys?"/i.test(cj);
  ok('config.json không chứa API key thật', real === 0, real ? `${real} key bị gửi về app!` : '');
  ok('config.json không còn trường api_keys', !field, field ? 'trường vẫn còn (cần cập nhật Code.gs)' : '');
}

const bad = await call('manifest', {}, 'sai-token');
ok('từ chối token sai', !bad.ok && bad.error === 'UNAUTHORIZED', bad.error || 'KHÔNG bị từ chối');

const ca = await call('configAppend', { file: 'regex_rules.json', entries: [] });
ok('configAppend (rỗng)', ca.ok && ca.data.added === 0, ca.ok ? '' : ca.error);
const cx = await call('configAppend', { file: 'config.json', entries: [] });
ok('configAppend chặn file không cho phép', !cx.ok && cx.error === 'FILE_NOT_ALLOWED', cx.error || '');

for (const a of ['putChapter', 'getChapter', 'findStory']) {
  const r = await call(a, { folder: '_GB_SelfTest', key: '_GB_SelfTest', number: '1', title: 'x', text: 'x' });
  ok(`${a} đã bỏ (không lưu truyện lên Drive)`, !r.ok && r.error === 'UNKNOWN_ACTION', r.ok ? 'vẫn chạy được' : r.error);
}

// Góp ý: gửi 1 email thật (kèm 1 ảnh nhỏ) + 1 email báo cáo nội dung AI đến chủ ứng dụng; quá 3000 từ phải bị từ chối
if (process.env.GB_SKIP_FEEDBACK !== '1') {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqPpfDwAEbAHmGQbIrwAAAABJRU5ErkJggg==';
  const dev = 'selftest-' + Date.now();
  const fb = await call('feedback', {
    text: 'Kiểm tra tự động: Góp ý từ GitHub Actions (proxy-check). Nếu bạn nhận được thư này kèm 1 ảnh thì chức năng Góp ý hoạt động.',
    contact: '',
    dev,
    meta: 'proxy-check · GitHub Actions',
    images: [{ name: 'kiem-tra.png', data: png }],
  });
  ok('feedback gửi email (kèm 1 ảnh)', fb.ok && fb.data?.sent === true, fb.ok ? 'đã gửi' : fb.error);
  // Báo cáo nội dung AI: cùng action feedback, kind 'report' -> email tiêu đề "[Global Book] Báo cáo nội dung AI: …"
  const rp = await call('feedback', {
    kind: 'report',
    text: '[BÁO CÁO NỘI DUNG AI] Kiểm tra tự động (proxy-check)\nTruyện: _GB_SelfTest\nChương: 1\nBản: Biên tập',
    contact: '',
    dev,
    meta: 'proxy-check · GitHub Actions',
    images: [],
  });
  ok('báo cáo nội dung AI gửi email', rp.ok && rp.data?.sent === true, rp.ok ? 'đã gửi (tiêu đề "Báo cáo nội dung AI")' : rp.error);
  const long = await call('feedback', { text: 'từ '.repeat(3001), dev });
  ok('feedback quá 3000 từ bị từ chối', !long.ok && long.error === 'TOO_LONG', long.ok ? 'lại gửi được' : long.error);
}

console.log(fail ? `::error::${fail} kiểm tra lỗi` : 'Tất cả chức năng Apps Script hoạt động đúng');
process.exit(fail ? 1 : 0);
