#!/usr/bin/env node
// Kho từ điển + model NER cache cho CI: máy ảo kiểm tra (APK thử) tải file ở đây thay vì Drive, để mỗi lần CI chạy
// không tốn lượt tải của file trên Drive (Drive tạm khoá file bị tải quá nhiều trong 24 giờ, ảnh hưởng người dùng thật).
//
//   node tools/res_mirror.mjs list    hỏi manifest qua proxy (GB_PROXY_URL/GB_PROXY_TOKEN), ghi $GB_RES_DIR/manifest.json,
//                                     in key=<hash> vào $GITHUB_OUTPUT (khoá của actions/cache)
//   node tools/res_mirror.mjs fetch   tải file còn thiếu từ Drive vào $GB_RES_DIR/files, xoá file không còn trong manifest;
//                                     cache đủ thì chỉ thử một file nhỏ nhất trên Drive để chắc link còn sống
//   node tools/res_mirror.mjs serve   phục vụ http://127.0.0.1:8765/f?id=..&u=.. (máy ảo gọi qua adb reverse)
//
// Bảo mật: ID file Drive chỉ nằm trong manifest.json ở thư mục tạm của job (không vào cache, không in ra log);
// file trong cache đặt tên bằng sha256(id:updated). Không bao giờ in ID ra.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const DIR = process.env.GB_RES_DIR || join(process.env.RUNNER_TEMP || '.', 'gbres');
const FILES = join(DIR, 'files');
const MAN = join(DIR, 'manifest.json');
const PORT = Number(process.env.GB_RES_PORT || 8765);
const nameOf = (f) => createHash('sha256').update(`${f.id}:${f.updated}`).digest('hex').slice(0, 32);
const filesOf = (m) => [...(m.dicts || []), ...(m.ner || [])].filter((f) => f && f.id);
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';

async function list() {
  const url = process.env.GB_PROXY_URL;
  if (!url) throw new Error('GB_PROXY_URL trống');
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ t: process.env.GB_PROXY_TOKEN || '', a: 'manifest' }), redirect: 'follow' });
  const j = await r.json();
  if (!j.ok) throw new Error('proxy: ' + (j.error || r.status));
  const files = filesOf(j.data);
  mkdirSync(DIR, { recursive: true });
  writeFileSync(MAN, JSON.stringify(files));
  const key = createHash('sha256').update(files.map(nameOf).sort().join(',')).digest('hex').slice(0, 24);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `key=${key}\n`);
  console.log(`manifest: ${files.length} file, ${mb(files.reduce((s, f) => s + (f.size || 0), 0))}, khoá cache ${key}`);
}

async function driveGet(f, range) {
  const r = await fetch(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(f.id)}&export=download&confirm=t`, {
    redirect: 'follow',
    headers: range ? { Range: range } : {},
  });
  // Drive báo quá lượt tải / lỗi bằng trang HTML
  if (!r.ok || /text\/html/i.test(r.headers.get('content-type') || '')) throw new Error(`Drive trả ${r.status} ${r.headers.get('content-type') || ''} cho ${f.name}`);
  return Buffer.from(await r.arrayBuffer());
}

async function fetchAll() {
  const files = JSON.parse(readFileSync(MAN, 'utf8'));
  mkdirSync(FILES, { recursive: true });
  const want = new Set(files.map(nameOf));
  for (const n of readdirSync(FILES)) if (!want.has(n)) unlinkSync(join(FILES, n)); // bản cũ: bỏ để cache không phình
  let got = 0;
  let bytes = 0;
  for (const f of files) {
    const p = join(FILES, nameOf(f));
    if (existsSync(p) && (!f.size || statSync(p).size === f.size)) continue;
    const buf = await driveGet(f);
    if (f.size && buf.length !== f.size) throw new Error(`${f.name}: nhận ${buf.length} byte, cần ${f.size}`);
    writeFileSync(p, buf);
    got++;
    bytes += buf.length;
  }
  if (got) console.log(`đã tải ${got} file từ Drive (${mb(bytes)}) vào cache`);
  else {
    // cache đủ: chỉ kiểm tra link Drive còn sống bằng 1 KB đầu của file nhỏ nhất
    const small = [...files].sort((a, b) => (a.size || 0) - (b.size || 0))[0];
    if (small) await driveGet(small, 'bytes=0-1023');
    console.log(`cache đủ ${files.length} file, không tải từ Drive (đã thử link Drive của 1 file nhỏ)`);
  }
}

function serve() {
  const files = JSON.parse(readFileSync(MAN, 'utf8'));
  let served = 0;
  createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const f = files.find((x) => x.id === u.searchParams.get('id') && x.updated === u.searchParams.get('u'));
    const p = f && join(FILES, nameOf(f));
    if (u.pathname !== '/f' || !p || !existsSync(p)) {
      res.writeHead(404).end();
      console.log('404 ' + (f ? f.name : '(không có trong manifest)'));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': statSync(p).size });
    createReadStream(p).pipe(res);
    console.log(`phục vụ ${f.name} (${++served})`);
  }).listen(PORT, '127.0.0.1', () => console.log(`kho cache: http://127.0.0.1:${PORT}`));
}

const cmd = process.argv[2];
try {
  if (cmd === 'list') await list();
  else if (cmd === 'fetch') await fetchAll();
  else if (cmd === 'serve') serve();
  else throw new Error('dùng: list | fetch | serve');
} catch (e) {
  console.error(String(e.message || e));
  process.exit(1);
}
