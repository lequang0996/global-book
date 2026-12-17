// Đóng gói tài nguyên lên GitHub (repo công khai lequang0996/fwsandroid, thư mục global-book/_res) — chạy trên máy dev:
//   node scripts/publish-res.mjs [--dry] [--repo <đường dẫn clone fwsandroid>] [--cfg <cfg_dump.json>]
//   [--keep <resmeta.json>]: mốc phiên bản app đang có (kv res:dicts / res:lac / res:mt lấy từ máy) để máy đã cài KHÔNG tải lại khi đổi sang nguồn GitHub;
//   lưu ở .devdrive/pub-keep.json kèm băm nội dung, nội dung đổi thì dùng mốc mới.
// (--cfg: thư mục cấu hình trên Drive không công khai thì lấy cấu hình đã có trên máy: { cj: config.json, rr: regex_rules.json })
// Lấy từ điển, model NER (analyzer.zip, hachimi.zip, korva.zip) và cấu hình từ các thư mục Drive công khai (ID trong .env.local,
// KHÔNG in ra, KHÔNG ghi vào repo), file đặt trên máy dev ở .devdrive/ner/ (vd. korva.zip chưa có trên Drive) cũng được lấy.
// config.json bỏ API key; regex_rules.json gộp thêm tools/junk_rules.json. Mỗi file mã hoá AES-GCM (khoá PACK trong src/core/pack.ts),
// chia phần ≤ 19 MiB, tên phần = băm bản mã (nội dung không đổi thì tên không đổi, git không thêm gì). manifest.bin mã hoá.
// Phần không còn dùng bị xoá khỏi thư mục. Xong thì commit + push repo fwsandroid.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, createHmac, createCipheriv } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { unzipSync, zipSync } from 'fflate';

const ROOT = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const REPO = resolve(args.includes('--repo') ? args[args.indexOf('--repo') + 1] : join(ROOT, '..', 'fwsandroid'));
const OUT = join(REPO, 'global-book', '_res');
const CACHE = join(ROOT, '.devdrive', 'pub-cache');
const PART = 19 * 1024 * 1024;
const CONFIG_FILES = ['config.json', 'regex_rules.json', 'prompt_bien_tap.txt'];
const CFG = args.includes('--cfg') ? JSON.parse(readFileSync(resolve(args[args.indexOf('--cfg') + 1]), 'utf8')) : null;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// ---- khoá (cùng khoá với app)
const packSrc = readFileSync(join(ROOT, 'src/core/pack.ts'), 'utf8');
const arr = (n) => JSON.parse(packSrc.match(new RegExp(`const ${n} = (\\[[\\d,]+\\]);`))[1]);
const KEY = Buffer.from(arr('K').map((v, i) => v ^ arr('X')[i]));
const MAC = createHash('sha256').update('gb-pack-iv|').update(KEY).digest();
function sealPart(plain) {
  const iv = createHmac('sha256', MAC).update(plain).digest().subarray(0, 12); // IV cố định theo nội dung: nội dung không đổi -> phần không đổi
  const c = createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  return Buffer.concat([Buffer.from('GBP1'), iv, body]);
}

// ---- Drive (thư mục công khai; ID đọc từ .env.local)
const env = Object.fromEntries(
  readFileSync(join(ROOT, '.env.local'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\w+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
async function listFolder(id, depth = 0) {
  if (!id) return [];
  const html = await (await fetch(`https://drive.google.com/embeddedfolderview?id=${id}`, { headers: { 'User-Agent': UA } })).text();
  const re = /<div class="flip-entry" id="entry-([\w-]+)"[\s\S]*?<a href="([^"]+)"[\s\S]*?<div class="flip-entry-title">([^<]*)<\/div>[\s\S]*?<div class="flip-entry-last-modified"><div>([^<]*)<\/div>/g;
  const out = [];
  let m;
  while ((m = re.exec(html))) {
    if (m[2].includes('/folders/')) {
      if (depth < 2) out.push(...(await listFolder(m[1], depth + 1)));
    } else out.push({ id: m[1], name: decode(m[3]), updated: decode(m[4]) });
  }
  return out;
}
async function driveFile(f) {
  mkdirSync(CACHE, { recursive: true });
  const p = join(CACHE, createHash('sha256').update(f.id + '|' + f.updated).digest('hex').slice(0, 24));
  if (existsSync(p)) return readFileSync(p);
  for (let i = 0; ; i++) {
    const r = await fetch(`https://drive.usercontent.google.com/download?id=${encodeURIComponent(f.id)}&export=download&confirm=t`, { headers: { 'User-Agent': UA } });
    const b = Buffer.from(await r.arrayBuffer());
    if (r.ok && !/^\s*<!doctype html/i.test(b.subarray(0, 64).toString())) {
      writeFileSync(p, b);
      return b;
    }
    if (i >= 2) throw new Error(`Drive: tải ${f.name} không được (HTTP ${r.status})`);
    await new Promise((s) => setTimeout(s, 3000));
  }
}
function stripKeys(text) {
  const o = JSON.parse(text);
  delete o.api_keys;
  if (o.gemini) {
    delete o.gemini.api_keys;
    delete o.gemini.api_key;
  }
  const s = JSON.stringify(o, null, 2);
  if (/AIza[0-9A-Za-z_-]{20,}/.test(s)) throw new Error('config.json còn API key: dừng');
  return s;
}
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

// ---- mốc phiên bản giữ nguyên (nội dung không đổi thì app không tải lại)
const KEEP_FILE = join(ROOT, '.devdrive', 'pub-keep.json');
const keep = existsSync(KEEP_FILE) ? JSON.parse(readFileSync(KEEP_FILE, 'utf8')) : {};
const seed = {};
if (args.includes('--keep')) {
  const r = JSON.parse(readFileSync(resolve(args[args.indexOf('--keep') + 1]), 'utf8'));
  Object.assign(seed, r.dicts?.value || {});
  for (const x of String(r.lac?.value || '').split('|')) if (x.includes('@')) seed[x.slice(0, x.lastIndexOf('@'))] = x.slice(x.lastIndexOf('@') + 1);
  if (r.mt?.value) seed['hachimi.zip'] = r.mt.value;
}
function stamp(name, sha) {
  const k = keep[name];
  if (k && k.sha === sha) return k.updated;
  if (seed[name] && !k) return (keep[name] = { sha, updated: seed[name] }).updated;
  return (keep[name] = { sha, updated: sha }).updated;
}

// ---- đóng gói
const used = new Set();
let newBytes = 0;
function pack(name, buf, updated, orig = buf) {
  const parts = [];
  for (let o = 0; o < buf.length || o === 0; o += PART) {
    const sealed = sealPart(buf.subarray(o, o + PART));
    const p = createHash('sha256').update(sealed).digest('hex').slice(0, 32) + '.bin';
    used.add(p);
    const dest = join(OUT, p);
    if (!existsSync(dest)) {
      newBytes += sealed.length;
      if (!DRY) writeFileSync(dest, sealed);
    }
    parts.push({ p, n: sealed.length });
    if (!buf.length) break;
  }
  const id = createHash('sha256').update(buf).digest('hex').slice(0, 24);
  // mốc phiên bản theo nội dung gốc (hachimi.zip gói lại kèm ort.wasm vẫn giữ mốc cũ nếu model không đổi)
  const origId = orig === buf ? id : createHash('sha256').update(orig).digest('hex').slice(0, 24);
  return { name, id, updated: updated || stamp(name, origId), size: buf.length, parts };
}

if (!DRY) {
  if (!existsSync(join(REPO, '.git'))) {
    console.log(`clone fwsandroid -> ${REPO}`);
    execFileSync('git', ['clone', '--filter=blob:none', 'https://github.com/lequang0996/fwsandroid.git', REPO], { stdio: 'inherit' });
  } else execFileSync('git', ['-C', REPO, 'pull', '--ff-only', '-q'], { stdio: 'inherit' });
  mkdirSync(OUT, { recursive: true });
}

const [dictList, nerList, cfgList] = await Promise.all([listFolder(env.GB_DEV_DICT_FOLDER), listFolder(env.GB_DEV_NER_FOLDER), listFolder(env.GB_DEV_CONFIG_FOLDER)]);
if (!dictList.length || !nerList.length || (!cfgList.length && !CFG)) throw new Error('Không đọc được thư mục Drive (kiểm tra .env.local)');

const dicts = [];
for (const f of dictList.filter((f) => /\.(txt|json|dic|bin|zip)$/i.test(f.name))) {
  const b = await driveFile(f);
  dicts.push(pack(f.name, b));
  console.log(`từ điển ${f.name}: ${mb(b.length)}`);
}
const ner = [];
const nerNames = new Set();
// hachimi.zip: thêm bộ chạy ONNX (ort.wasm, onnxruntime-web, MIT) vì app không còn đóng file này
const ORT_WASM = join(ROOT, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm');
function withWasm(name, b) {
  if (!/^hachimi\.zip$/i.test(name)) return b;
  const z = unzipSync(new Uint8Array(b));
  z['ort.wasm'] = new Uint8Array(readFileSync(ORT_WASM));
  return Buffer.from(zipSync(z, { level: 6 })); // nén lại (phần mã hoá không nén được nữa)
}
for (const f of nerList) {
  const raw = await driveFile(f);
  const b = withWasm(f.name, raw);
  ner.push(pack(f.name, b, undefined, raw));
  nerNames.add(f.name.toLowerCase());
  console.log(`NER ${f.name}: ${mb(b.length)}`);
}
// file trên máy dev chưa có trên Drive (vd. korva.zip)
for (const dir of [join(ROOT, '.devdrive', 'ner'), join(ROOT, '.devdrive', 'mt')]) {
  if (!existsSync(dir)) continue;
  for (const n of readdirSync(dir)) {
    if (nerNames.has(n.toLowerCase()) || !/\.zip$/i.test(n)) continue;
    const raw = readFileSync(join(dir, n));
    const b = withWasm(n, raw);
    ner.push(pack(n, b, undefined, raw));
    nerNames.add(n.toLowerCase());
    console.log(`NER (máy dev) ${n}: ${mb(b.length)}`);
  }
}
const files = {};
for (const name of CONFIG_FILES) {
  const f = cfgList.find((x) => x.name === name);
  const dump = CFG && { 'config.json': CFG.cj, 'regex_rules.json': CFG.rr }[name];
  if (!f && !dump) continue;
  let text = f ? (await driveFile(f)).toString('utf8') : dump;
  if (name === 'config.json') text = stripKeys(text);
  if (name === 'regex_rules.json') {
    const cur = JSON.parse(text);
    const have = new Set(cur.map((e) => e.pattern || e.regex));
    for (const e of JSON.parse(readFileSync(join(ROOT, 'tools/junk_rules.json'), 'utf8'))) if (!have.has(e.pattern)) cur.push(e);
    text = JSON.stringify(cur, null, 2);
  }
  files[name] = text;
}
const cfgVersion = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16);
const manifest = { v: 1, at: new Date().toISOString(), dicts, ner, config: { files, version: 'gh-' + cfgVersion } };
const man = sealPart(Buffer.from(JSON.stringify(manifest)));
if (!DRY) writeFileSync(KEEP_FILE, JSON.stringify(keep, null, 1));
const total = [...dicts, ...ner].reduce((n, f) => n + f.parts.reduce((m, p) => m + p.n, 0), 0);
console.log(`tổng ${mb(total)} (${used.size} phần), phần mới ${mb(newBytes)}; cấu hình ${Object.keys(files).join(', ')}`);
if (DRY) process.exit(0);

writeFileSync(join(OUT, 'manifest.bin'), man);
for (const n of readdirSync(OUT)) if (n.endsWith('.bin') && n !== 'manifest.bin' && !used.has(n)) unlinkSync(join(OUT, n));
execFileSync('git', ['-C', REPO, 'add', '-A', 'global-book/_res'], { stdio: 'inherit' });
const changed = execFileSync('git', ['-C', REPO, 'status', '--porcelain', 'global-book/_res']).toString().trim();
if (!changed) {
  console.log('không có gì thay đổi');
  process.exit(0);
}
execFileSync('git', ['-C', REPO, 'commit', '-q', '-m', 'Global Book: update encrypted resources'], { stdio: 'inherit' });
execFileSync('git', ['-C', REPO, 'push', '-q'], { stdio: 'inherit' });
console.log('đã đẩy lên GitHub');
void statSync;
