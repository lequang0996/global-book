// CHỈ DÙNG KHI DEV (vite serve): giả lập máy chủ Apps Script để bản web tải dữ liệu thật từ các thư mục Drive công khai.
// ID thư mục đọc từ .env.local (đã gitignore), KHÔNG bao giờ vào bundle hay repo:
//   GB_DEV_DICT_FOLDER, GB_DEV_NER_FOLDER, GB_DEV_CONFIG_FOLDER, GB_DEV_TRANSLATED_FOLDER
// Ghi (putChapter, configAppend) chỉ lưu vào thư mục .devdrive/ trên máy dev.
// Thêm /__gb/fetch?u=... để bản web đọc được nguồn truyện online (vượt CORS khi dev), cả http lẫn https.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { readEpub, setChapter, buildEpub, sortedNums, chapterText, chapterSig } from './gas-epub.mjs';
import { join } from 'node:path';
import { Readable } from 'node:stream';

const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const LOCAL = '.devdrive';
const CONFIG_FILES = ['config.json', 'regex_rules.json', 'tu_cum_thay_the.json', 'cum_ngoai_le.json', 'prompt_bien_tap.txt'];
const dl = (id) => `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

const listCache = new Map();
async function listFolder(id) {
  const hit = listCache.get(id);
  if (hit && Date.now() - hit.t < 60_000) return hit.v;
  const html = await (await fetch(`https://drive.google.com/embeddedfolderview?id=${id}`, { headers: { 'User-Agent': UA } })).text();
  const out = [];
  const re = /<div class="flip-entry" id="entry-([\w-]+)"[\s\S]*?<a href="([^"]+)"[\s\S]*?<div class="flip-entry-title">([^<]*)<\/div>[\s\S]*?<div class="flip-entry-last-modified"><div>([^<]*)<\/div>/g;
  let m;
  while ((m = re.exec(html))) out.push({ id: m[1], name: decode(m[3]), folder: m[2].includes('/folders/'), updated: decode(m[4]) });
  listCache.set(id, { t: Date.now(), v: out });
  return out;
}
async function listFiles(id, depth = 0) {
  if (!id) return [];
  const res = [];
  for (const e of await listFolder(id)) {
    if (e.folder) { if (depth < 2) res.push(...(await listFiles(e.id, depth + 1))); }
    else res.push({ name: e.name, id: e.id, size: 0, updated: e.updated });
  }
  return res;
}
async function fileText(id) {
  const r = await fetch(dl(id), { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`Drive HTTP ${r.status}`);
  return r.text();
}
function stripKeys(text) {
  try {
    const o = JSON.parse(text);
    delete o.api_keys;
    if (o.gemini) { delete o.gemini.api_keys; delete o.gemini.api_key; }
    return JSON.stringify(o, null, 2);
  } catch { return '{}'; }
}
// giống Code.gs: EPUB của truyện nằm thẳng trong Translated (không có thư mục riêng)
const epubPath = (folder) => join(LOCAL, 'Translated', `${safe(folder)}.epub`);
const chapRe = (n) => new RegExp(`^ch(ư|u)(ơ|o)ng\\s*0*${String(n).replace(/[.\-]/g, '\\$&')}(\\s|[-:.]|$)`, 'i');

export function gbDevProxy(env) {
  const F = { dict: env.GB_DEV_DICT_FOLDER, ner: env.GB_DEV_NER_FOLDER, config: env.GB_DEV_CONFIG_FOLDER, tr: env.GB_DEV_TRANSLATED_FOLDER, voices: env.GB_DEV_VOICES_FOLDER };
  async function findStory(folder, key) {
    const subs = (await listFolder(F.tr)).filter((e) => e.folder);
    const f = subs.find((e) => e.name === safe(folder)) || subs.find((e) => e.name === safe(key)) || subs.find((e) => e.name.startsWith(safe(key) + ' - '));
    return f || null;
  }
  const actions = {
    manifest: async () => ({ dicts: await listFiles(F.dict), ner: await listFiles(F.ner), config: await listFiles(F.config, 2), voices: F.voices ? await listFiles(F.voices) : [] }),
    config: async () => {
      const list = await listFiles(F.config, 2);
      const files = {};
      for (const name of CONFIG_FILES) {
        const local = join(LOCAL, 'config', name);
        const f = list.find((x) => x.name === name);
        if (existsSync(local)) files[name] = readFileSync(local, 'utf8');
        else if (f) files[name] = await fileText(f.id);
        if (name === 'config.json' && files[name]) files[name] = stripKeys(files[name]);
      }
      return { files, version: 'dev-' + list.map((f) => f.updated).join('|').length };
    },
    configAppend: async ({ file, entries }) => {
      mkdirSync(join(LOCAL, 'config'), { recursive: true });
      const local = join(LOCAL, 'config', file);
      let arr = [];
      if (existsSync(local)) arr = JSON.parse(readFileSync(local, 'utf8'));
      else { const f = (await listFiles(F.config, 2)).find((x) => x.name === file); if (f) arr = JSON.parse(await fileText(f.id)); }
      const k = (e) => JSON.stringify([e.kind, e.find, e.han, e.prefix, e.pattern, e.regex, e.phrase]);
      const seen = new Set(arr.map(k));
      let added = 0;
      for (const e of entries || []) if (!seen.has(k(e))) { seen.add(k(e)); arr.push(e); added++; }
      writeFileSync(local, JSON.stringify(arr, null, 2));
      return { added };
    },
    findStory: async ({ folder, key }) => {
      const f = await findStory(folder, key);
      const dir = join(LOCAL, 'Translated', safe(folder));
      const local = [];
      const ep = [epubPath(folder), join(dir, `${safe(folder)}.epub`)].find((x) => existsSync(x));
      if (ep) { const b = readEpub(readFileSync(ep)); local.push(...sortedNums(b.meta).map((n) => b.meta[n])); }
      if (existsSync(dir)) local.push(...readdirSync(dir).filter((x) => !/\.epub$/i.test(x)));
      if (!f) return { folder: local.length ? safe(folder) : null, chapters: local };
      return { folder: f.name, chapters: [...(await listFolder(f.id)).map((e) => e.name), ...local] };
    },
    getChapter: async ({ folder, key, number }) => {
      const dir = join(LOCAL, 'Translated', safe(folder));
      for (const ep of [epubPath(folder), join(dir, `${safe(folder)}.epub`)]) {
        if (!existsSync(ep)) continue;
        const book = readEpub(readFileSync(ep));
        const text = chapterText(book, number);
        if (text) return { name: `${safe(folder)}.epub`, text, sig: chapterSig(book, number) };
      }
      if (existsSync(dir)) {
        const n = readdirSync(dir).find((x) => chapRe(number).test(x));
        if (n) return { name: n, text: readFileSync(join(dir, n), 'utf8') };
      }
      const rootEp = (await listFolder(F.tr)).find((e) => !e.folder && (e.name === `${safe(folder)}.epub` || e.name === `${safe(key)}.epub`));
      if (rootEp) {
        const r = await fetch(dl(rootEp.id), { headers: { 'User-Agent': UA } });
        const book = r.ok ? readEpub(Buffer.from(await r.arrayBuffer())) : null;
        const text = book ? chapterText(book, number) : null;
        if (text) return { name: rootEp.name, text, sig: chapterSig(book, number) };
      }
      const f = await findStory(folder, key);
      if (!f) return null;
      const files = (await listFolder(f.id)).filter((e) => !e.folder);
      const e = files.find((x) => /\.epub$/i.test(x.name));
      if (e) {
        const r = await fetch(dl(e.id), { headers: { 'User-Agent': UA } });
        const text = r.ok ? chapterText(readEpub(Buffer.from(await r.arrayBuffer())), number) : null;
        if (text) return { name: e.name, text };
      }
      const c = files.find((x) => chapRe(number).test(x.name));
      return c ? { name: c.name, text: await fileText(c.id) } : null;
    },
    // giống Code.gs: mỗi truyện một file EPUB, chương .txt cũ được chuyển vào rồi xoá
    // Góp ý: bản dev chỉ ghi vào .devdrive/feedback/, không gửi email
    feedback: async ({ text, contact, meta, images }) => {
      const dir = join(LOCAL, 'feedback', String(Date.now()));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'feedback.txt'), `${text}\n\n---\nLiên hệ: ${contact || ''}\n${meta || ''}\n`);
      (images || []).forEach((im, i) => writeFileSync(join(dir, `${i + 1}.jpg`), Buffer.from(im.data || '', 'base64')));
      return { sent: true };
    },
    putChapter: async ({ folder, number, text, sig }) => {
      const dir = join(LOCAL, 'Translated', safe(folder)); // bố cục cũ: thư mục riêng -> gộp vào rồi xoá
      mkdirSync(join(LOCAL, 'Translated'), { recursive: true });
      const ep = epubPath(folder);
      const book = readEpub(existsSync(ep) ? readFileSync(ep) : null);
      const oldEp = join(dir, `${safe(folder)}.epub`);
      if (existsSync(oldEp)) {
        const ob = readEpub(readFileSync(oldEp));
        for (const n of sortedNums(ob.meta)) if (!book.meta[n]) { const t = chapterText(ob, n); if (t) setChapter(book, n, t); }
      }
      for (const x of existsSync(dir) ? readdirSync(dir) : []) {
        const m = /^ch(?:ư|u)(?:ơ|o)ng\s*0*([0-9][0-9.]*)\b.*\.txt$/i.exec(x);
        if (!m) continue;
        if (!book.meta[m[1]]) setChapter(book, m[1], readFileSync(join(dir, x), 'utf8'));
        rmSync(join(dir, x));
      }
      setChapter(book, number, text, sig);
      const title = safe(folder).includes(' - ') ? safe(folder).split(' - ').slice(1).join(' - ') : safe(folder);
      writeFileSync(ep, buildEpub(book, title));
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      return { name: `${safe(folder)}.epub` };
    },
  };

  return {
    name: 'gb-dev-proxy',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/__gb')) return next();
        try {
          const u = new URL(req.url, 'http://x');
          if (u.pathname === '/__gb/dl' || u.pathname === '/__gb/fetch') {
            const target = u.pathname === '/__gb/dl' ? dl(u.searchParams.get('id')) : u.searchParams.get('u');
            if (!/^https?:\/\//.test(target || '')) throw new Error('BAD_URL');
            const body = req.method === 'POST' ? await new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); }) : undefined;
            // header trình duyệt không cho đặt (Cookie, Referer…) được gửi dưới tên x-gb-h-<tên> (xem src/core/http.ts)
            const fwd = { 'User-Agent': UA };
            for (const [k, v] of Object.entries(req.headers)) {
              if (k === 'content-type' || k === 'accept' || k === 'accept-language') fwd[k] = v;
              else if (k.startsWith('x-gb-h-')) fwd[k.slice(7)] = v;
            }
            const r = await fetch(target, { method: req.method, body, headers: fwd });
            res.statusCode = r.status;
            // fetch đã giải nén: chỉ giữ content-length khi trang gốc không nén (tránh cắt cụt nội dung)
            for (const h of r.headers.get('content-encoding') ? ['content-type'] : ['content-type', 'content-length']) if (r.headers.get(h)) res.setHeader(h, r.headers.get(h));
            const sc = r.headers.getSetCookie?.() || [];
            if (sc.length) res.setHeader('x-gb-set-cookie', sc.join(', '));
            res.setHeader('x-gb-url', r.url);
            if (!r.body) return res.end();
            return Readable.fromWeb(r.body).pipe(res);
          }
          const body = await new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b)); });
          const q = JSON.parse(body || '{}');
          const fn = actions[q.a];
          if (!fn) throw new Error('UNKNOWN_ACTION');
          const data = await fn(q);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, data }));
        } catch (e) {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: String(e?.message || e) }));
        }
      });
    },
  };
}
