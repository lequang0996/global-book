// Kiểm tra máy chủ Apps Script (chạy trên GitHub Actions bằng secret GB_PROXY_URL / GB_PROXY_TOKEN; không in địa chỉ/token).
// Đọc: manifest, config, findStory, getChapter. Ghi: putChapter rồi getChapter lại trong thư mục thử "_GB_SelfTest"
// (thư mục Translated). configAppend gửi danh sách rỗng (không đổi file). Token sai phải bị từ chối.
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

const folder = '_GB_SelfTest';
const stamp = new Date().toISOString();
const text = `Chương 1: Kiểm tra\nBản kiểm tra tự động ${stamp}`;
const p = await call('putChapter', { folder, key: folder, number: '1', title: 'Kiểm tra', text });
ok('putChapter (ghi lên Drive)', p.ok, p.ok ? p.data.name : p.error);

ok('lưu dạng EPUB (một file mỗi truyện)', p.ok && /\.epub$/i.test(p.data.name), p.ok ? p.data.name : '');

const g = await call('getChapter', { folder, key: folder, number: '1' });
ok('getChapter đọc lại đúng nội dung', g.ok && g.data && g.data.text === text, g.ok ? (g.data ? g.data.name : 'null') : g.error);

// ghi đè chương 1 + thêm chương 2 có ký tự đặc biệt
const text1 = `Chương 1: Kiểm tra (ghi đè)
Đã ghi đè ${stamp}`;
const text2 = `Chương 2: Ký tự <đặc biệt> & "trích dẫn"
Dòng 2 ${stamp}`;
const p1 = await call('putChapter', { folder, key: folder, number: '1', title: 'Kiểm tra', text: text1 });
const p2 = await call('putChapter', { folder, key: folder, number: '2', title: 'Ký tự', text: text2 });
const g1 = await call('getChapter', { folder, key: folder, number: '1' });
const g2 = await call('getChapter', { folder, key: folder, number: '2' });
ok('ghi đè chương đã có', p1.ok && g1.ok && g1.data && g1.data.text === text1, p1.error || g1.error || '');
ok('chương có ký tự đặc biệt', p2.ok && g2.ok && g2.data && g2.data.text === text2, p2.error || g2.error || '');

const f = await call('findStory', { folder, key: folder });
ok('findStory', f.ok && f.data.folder === folder && f.data.chapters.length > 0, f.ok ? `${f.data.chapters.length} file` : f.error);

const n = await call('getChapter', { folder, key: folder, number: '99999' });
ok('getChapter chương không có -> null', n.ok && n.data === null, n.ok ? '' : n.error);

const tr = await call('findStory', { folder: '', key: '' });
ok('findStory rỗng -> không có', tr.ok && tr.data.folder === null);

// mỗi nguồn một file: "<tên> - <nguồn>.epub"; dấu vân tay nguyên văn (sig) được lưu và trả lại
const sfolder = `${folder} - Nguon`;
const sig = 's1:' + '0123abcd'.repeat(64);
const ps = await call('putChapter', { folder: `${sfolder} - sto9`, key: folder, source: 'sto9', number: '1', title: 'Nguồn', text: text1, sig });
ok('putChapter theo nguồn -> file "… - sto9.epub"', ps.ok && /- sto9\.epub$/.test(ps.data?.name || ''), ps.ok ? ps.data.name : ps.error);
const gs = await call('getChapter', { folder: `${sfolder} - sto9`, key: folder, source: 'sto9', number: '1' });
ok('getChapter trả dấu vân tay nguyên văn', gs.ok && gs.data?.sig === sig, gs.ok ? (gs.data?.sig || 'không có sig').slice(0, 20) : gs.error);
const go = await call('getChapter', { folder: `${sfolder} - 69shuba`, key: folder, source: '69shuba', number: '1' });
ok('nguồn khác không đọc file của sto9', go.ok && (!go.data || !/- sto9\.epub$/.test(go.data.name)), go.ok ? (go.data ? go.data.name : 'null') : go.error);

// Góp ý: gửi 1 email thật (kèm 1 ảnh nhỏ) đến chủ ứng dụng; quá 3000 từ phải bị từ chối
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
  const long = await call('feedback', { text: 'từ '.repeat(3001), dev });
  ok('feedback quá 3000 từ bị từ chối', !long.ok && long.error === 'TOO_LONG', long.ok ? 'lại gửi được' : long.error);
}

console.log(fail ? `::error::${fail} kiểm tra lỗi` : 'Tất cả chức năng Apps Script hoạt động đúng');
process.exit(fail ? 1 : 0);
