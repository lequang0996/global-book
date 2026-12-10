/**
 * Global Book — máy chủ trung gian Google Apps Script.
 *
 * Mục đích: ứng dụng KHÔNG biết link/ID thư mục Google Drive của chủ ứng dụng.
 * Mọi ID thư mục chỉ nằm trong Script Properties (Project Settings → Script Properties):
 *
 *   TOKEN              chuỗi ngẫu nhiên dài, phải trùng với GB_PROXY_TOKEN trong GitHub Secrets
 *   DICT_FOLDER        ID thư mục từ điển QT (Names, PhienAm, Pronouns, Rule, VietPhrase)
 *   NER_FOLDER         ID thư mục NER (analyzer.zip hoặc thư mục model/ chứa lac_weights.bin, word.dic, tag.dic, q2b.dic)
 *   TRANSLATED_FOLDER  ID thư mục "Translated" chứa bản biên tập
 *   CONFIG_FOLDER      ID thư mục cấu hình (config.json, regex_rules.json, ...)
 *   VOICES_FOLDER      ID thư mục giọng đọc Piper (<giọng>.onnx + <giọng>.onnx.json)
 *   FEEDBACK_EMAIL     (tuỳ chọn) email nhận góp ý; bỏ trống = email của tài khoản chạy script
 *
 * Triển khai: Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
 * Gemini KHÔNG đi qua đây: người dùng tự nhập API key trong ứng dụng.
 * Xem hướng dẫn chi tiết ở server/apps-script/HUONG-DAN.md.
 */

var CONFIG_FILES = ['config.json', 'regex_rules.json', 'tu_cum_thay_the.json', 'cum_ngoai_le.json', 'prompt_bien_tap.txt'];
var APPENDABLE = ['tu_cum_thay_the.json', 'regex_rules.json', 'cum_ngoai_le.json'];
var MAX_TEXT = 400000; // ký tự tối đa mỗi chương gửi lên

function prop_(k) {
  return PropertiesService.getScriptProperties().getProperty(k) || '';
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return out_({ ok: true, data: 'Global Book proxy' });
}

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var token = prop_('TOKEN');
    if (!token || req.t !== token) return out_({ ok: false, error: 'UNAUTHORIZED' });
    var fn = ACTIONS[req.a];
    if (!fn) return out_({ ok: false, error: 'UNKNOWN_ACTION' });
    return out_({ ok: true, data: fn(req) });
  } catch (err) {
    return out_({ ok: false, error: String((err && err.message) || err) });
  }
}

var ACTIONS = {
  manifest: function () {
    return { dicts: listFiles_(prop_('DICT_FOLDER'), true), ner: listFiles_(prop_('NER_FOLDER'), true), config: listFiles_(prop_('CONFIG_FOLDER'), false), voices: listFiles_(prop_('VOICES_FOLDER'), true) };
  },

  config: function () {
    var folder = DriveApp.getFolderById(prop_('CONFIG_FOLDER'));
    var files = {};
    var stamps = [];
    CONFIG_FILES.forEach(function (name) {
      var f = firstFile_(folder, name);
      if (!f) return;
      var text = f.getBlob().getDataAsString('UTF-8');
      if (name === 'config.json') text = stripKeys_(text);
      files[name] = text;
      stamps.push(name + ':' + f.getLastUpdated().getTime());
    });
    return { files: files, version: hash_(stamps.join('|')) };
  },

  configAppend: function (req) {
    var name = String(req.file || '');
    if (APPENDABLE.indexOf(name) < 0) throw new Error('FILE_NOT_ALLOWED');
    var entries = Array.isArray(req.entries) ? req.entries.slice(0, 200) : [];
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var folder = DriveApp.getFolderById(prop_('CONFIG_FOLDER'));
      var f = firstFile_(folder, name);
      var arr = [];
      if (f) {
        try { arr = JSON.parse(f.getBlob().getDataAsString('UTF-8')) || []; } catch (x) { arr = []; }
      }
      var seen = {};
      arr.forEach(function (it) { seen[entryKey_(it)] = 1; });
      var added = 0;
      entries.forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        var k = entryKey_(it);
        if (seen[k]) return;
        seen[k] = 1;
        arr.push(it);
        added++;
      });
      if (added) {
        var body = JSON.stringify(arr, null, 2);
        if (f) f.setContent(body);
        else folder.createFile(name, body, 'application/json');
      }
      return { added: added };
    } finally {
      lock.releaseLock();
    }
  },

  findStory: function (req) {
    var epub = findStoryEpubFor_(req).file;
    var old = findStoryFolder_(req.folder, req.key); // bố cục cũ: thư mục riêng cho truyện
    if (!epub && !old) return { folder: null, chapters: [] };
    var names = [];
    var meta = readEpub_(epub || (old && findEpub_(old))).meta;
    sortedNums_(meta).forEach(function (n) { names.push(meta[n] || 'Chương ' + n); });
    if (old) {
      var it = old.getFiles();
      while (it.hasNext()) {
        var f = it.next();
        if (!/\.epub$/i.test(f.getName())) names.push(f.getName());
      }
    }
    return { folder: epub ? epub.getName().replace(/\.epub$/i, '') : old.getName(), chapters: names };
  },

  /** Đọc một chương: từ file EPUB của truyện (có bộ nhớ đệm), hoặc file .txt cũ nếu chưa chuyển. */
  getChapter: function (req) {
    var number = cleanNum_(req.number);
    if (!number) return null;
    var epub = findStoryEpubFor_(req).file;
    var old = epub ? null : findStoryFolder_(req.folder, req.key);
    if (!epub && old) epub = findEpub_(old);
    if (epub) {
      var cache = CacheService.getScriptCache();
      var ck = 'gbc2:' + epub.getId() + ':' + epub.getLastUpdated().getTime() + ':';
      var hit = cache.get(ck + number);
      if (hit !== null) {
        if (!hit) return null;
        var h = JSON.parse(hit);
        return { name: epub.getName(), text: h.t, sig: h.s || '' };
      }
      var book = readEpub_(epub);
      var nums = sortedNums_(book.meta);
      var at = nums.indexOf(number);
      // lưu đệm chương này và vài chương sau (ứng dụng thường hỏi chương đang đọc + 3 chương tiếp theo)
      var put = {};
      if (at < 0) put[ck + number] = ''; // chương chưa có trong EPUB
      nums.slice(Math.max(0, at), Math.max(0, at) + 6).forEach(function (n) {
        var b = book.files[chapterPath_(n)];
        var t = b ? xhtmlToText_(b.getDataAsString('UTF-8')) : '';
        if (t.length < 90000) put[ck + n] = t ? JSON.stringify({ t: t, s: (book.src || {})[n] || '' }) : '';
      });
      try { cache.putAll(put, 21600); } catch (e) {}
      var blob = at >= 0 ? book.files[chapterPath_(number)] : null;
      if (blob) return { name: epub.getName(), text: xhtmlToText_(blob.getDataAsString('UTF-8')), sig: (book.src || {})[number] || '' };
    }
    if (!old) return null;
    var f = findChapterFile_(old, number);
    if (!f) return null;
    return { name: f.getName(), text: f.getBlob().getDataAsString('UTF-8') };
  },

  /**
   * Ghi (ghi đè) một chương vào file EPUB của truyện, nằm thẳng trong thư mục Translated:
   * "Translated/<Tên Trung - Tên Việt>.epub". Truyện còn thư mục riêng (bố cục cũ): gộp EPUB/.txt cũ vào rồi bỏ thư mục vào thùng rác.
   */
  putChapter: function (req) {
    var text = String(req.text || '');
    if (!text.trim()) throw new Error('EMPTY');
    if (text.length > MAX_TEXT) throw new Error('TOO_LARGE');
    var number = cleanNum_(req.number);
    if (!number) throw new Error('NO_NUMBER');
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      var root = DriveApp.getFolderById(prop_('TRANSLATED_FOLDER'));
      var found = findStoryEpubFor_(req);
      var epub = found.file;
      var book = readEpub_(epub);
      var old = findStoryFolder_(req.folder, req.key);
      if (old) {
        var ob = readEpub_(findEpub_(old));
        sortedNums_(ob.meta).forEach(function (n) {
          var b = ob.files[chapterPath_(n)];
          if (b && !book.meta[n]) setChapter_(book, n, xhtmlToText_(b.getDataAsString('UTF-8')));
        });
        var it = old.getFiles();
        while (it.hasNext()) {
          var f = it.next();
          var m = /^ch(?:ư|u)(?:ơ|o)ng\s*0*([0-9][0-9.]*)\b.*\.txt$/i.exec(f.getName());
          if (!m) continue;
          var n = cleanNum_(m[1]);
          if (n && !book.meta[n]) setChapter_(book, n, f.getBlob().getDataAsString('UTF-8'));
        }
      }
      setChapter_(book, number, text, req.sig);
      // file cũ không ghi nguồn: nguồn ghi đầu tiên nhận file, đổi sang tên có nguồn
      var base = epub && !found.legacy ? epub.getName().replace(/\.epub$/i, '') : req.source ? safe_(req.folder) : old ? safe_(old.getName()) : safe_(req.folder || req.key);
      var name = base + '.epub';
      root.createFile(buildEpub_(book, titleOf_(base), name)); // DriveApp không thay được nội dung nhị phân -> tạo file mới, bỏ file cũ vào thùng rác
      if (epub) epub.setTrashed(true);
      if (old) old.setTrashed(true);
      return { name: name };
    } finally {
      lock.releaseLock();
    }
  },

  /** Góp ý từ app -> email chủ ứng dụng. Tối đa 3000 từ, 3 ảnh; mỗi máy 5 lần/giờ. */
  feedback: function (req) {
    var text = String(req.text || '').trim();
    if (!text) throw new Error('EMPTY');
    if (text.length > 60000 || text.split(/\s+/).length > 3000) throw new Error('TOO_LONG');
    var dev = String(req.dev || '').slice(0, 40) || 'unknown';
    var cache = CacheService.getScriptCache();
    var ck = 'fb:' + dev;
    var n = Number(cache.get(ck) || 0);
    if (n >= 5) throw new Error('RATE_LIMIT');
    if (MailApp.getRemainingDailyQuota() < 1) throw new Error('QUOTA');
    var to = prop_('FEEDBACK_EMAIL') || Session.getEffectiveUser().getEmail();
    var contact = String(req.contact || '').trim().slice(0, 120);
    var meta = String(req.meta || '').slice(0, 400);
    var atts = [];
    var total = 0;
    (Array.isArray(req.images) ? req.images.slice(0, 3) : []).forEach(function (im, i) {
      var bytes = Utilities.base64Decode(String((im && im.data) || ''));
      total += bytes.length;
      if (bytes.length > 3 * 1024 * 1024 || total > 8 * 1024 * 1024) throw new Error('IMAGE_TOO_BIG');
      var name = String((im && im.name) || ('anh-' + (i + 1) + '.jpg')).replace(/[^\w.\- ]+/g, '_').slice(0, 80);
      atts.push(Utilities.newBlob(bytes, 'image/jpeg', name));
    });
    var first = text.replace(/\s+/g, ' ').slice(0, 60);
    var body = text + '\n\n---\nLiên hệ: ' + (contact || '(không để lại)') + '\nThiết bị: ' + meta + '\nMã máy: ' + dev;
    var opt = { name: 'Global Book - Góp ý', attachments: atts };
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact)) opt.replyTo = contact;
    MailApp.sendEmail(to, '[Global Book] Góp ý: ' + first, body, opt);
    cache.put(ck, String(n + 1), 3600);
    return { sent: true };
  },

};

/* ---------- tiện ích ---------- */

function listFiles_(folderId, recursive) {
  if (!folderId) return [];
  var out = [];
  (function walk(folder, depth) {
    var it = folder.getFiles();
    while (it.hasNext()) {
      var f = it.next();
      out.push({ name: f.getName(), id: f.getId(), size: f.getSize(), updated: String(f.getLastUpdated().getTime()) });
    }
    if (!recursive || depth > 2) return;
    var sub = folder.getFolders();
    while (sub.hasNext()) walk(sub.next(), depth + 1);
  })(DriveApp.getFolderById(folderId), 0);
  return out;
}

function firstFile_(folder, name) {
  var it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

/** Xoá mọi trường API key (ở bất kỳ cấp nào, vd. edit.gemini.api_keys) trước khi gửi cấu hình cho ứng dụng. */
function stripKeys_(text) {
  try {
    var obj = JSON.parse(text);
    (function walk(o) {
      if (!o || typeof o !== 'object') return;
      Object.keys(o).forEach(function (k) {
        if (/^api_?keys?$/i.test(k) || /^(gemini_)?api_?key/i.test(k)) delete o[k];
        else walk(o[k]);
      });
    })(obj);
    return JSON.stringify(obj, null, 2);
  } catch (e) {
    return '{}';
  }
}

function entryKey_(e) {
  return JSON.stringify([e.kind, e.find, e.han, e.prefix, e.pattern, e.regex, e.phrase]);
}

function safe_(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
}

function findStoryFolder_(name, key) {
  var root = DriveApp.getFolderById(prop_('TRANSLATED_FOLDER'));
  name = safe_(name);
  key = safe_(key);
  if (name) {
    var it = root.getFoldersByName(name);
    if (it.hasNext()) return it.next();
  }
  if (!key) return null;
  var exact = root.getFoldersByName(key);
  if (exact.hasNext()) return exact.next();
  var q = 'title contains "' + key.replace(/["\\]/g, ' ') + '"';
  var it2 = root.searchFolders(q);
  while (it2.hasNext()) {
    var f = it2.next();
    if (f.getName().indexOf(key + ' - ') === 0) return f;
  }
  return null;
}

function findChapterFile_(folder, number) {
  if (!number) return null;
  var re = new RegExp('^ch(ư|u)(ơ|o)ng\\s*0*' + number.replace(/[.\-]/g, '\\$&') + '(\\s|[-:.]|$)', 'i');
  var it = folder.searchFiles('title contains "' + number + '"');
  while (it.hasNext()) {
    var f = it.next();
    if (re.test(f.getName())) return f;
  }
  return null;
}

/* ---------- EPUB (một file cho mỗi truyện) ---------- */

var EPUB_DIR = 'OEBPS/';

function cleanNum_(n) {
  return String(n || '').replace(/[^0-9A-Za-z.\-]/g, '');
}

function chapterPath_(n) {
  return EPUB_DIR + 'ch-' + n + '.xhtml';
}

/** Tên sách: phần tiếng Việt của "Tên Trung - Tên Việt", hoặc cả tên. */
function titleOf_(name) {
  var i = name.indexOf(' - ');
  return i > 0 ? name.slice(i + 3) : name;
}

/**
 * Mỗi nguồn (trang web) một file riêng: "<Tên Trung> - <Tên Việt> - <nguồn>.epub" (vd. "… - sto9.epub", "… - 69shuba.epub");
 * máy đọc nguồn nào thì đọc/ghi file của nguồn đó. File cũ không ghi nguồn được đọc tạm, và được đổi sang tên có nguồn
 * ở lần ghi đầu tiên của một nguồn (nguồn đó nhận file cũ). Truyện nhập từ file (không có nguồn) dùng tên không ghi nguồn.
 * Trả về { file, legacy } (legacy = file cũ không ghi nguồn trong khi máy có nguồn).
 */
var SOURCE_SUFFIX_RE_ = / - [a-z0-9][a-z0-9.]*\.epub$/;
function findStoryEpubFor_(req) {
  var source = safe_(req.source || '');
  if (!source) return { file: findStoryEpub_(req.folder, req.key), legacy: false };
  var root = DriveApp.getFolderById(prop_('TRANSLATED_FOLDER'));
  var name = safe_(req.folder), key = safe_(req.key), tail = ' - ' + source + '.epub';
  var it = root.getFilesByName(name + '.epub');
  if (it.hasNext()) return { file: it.next(), legacy: false };
  var legacy = null;
  if (key) {
    var it2 = root.searchFiles('title contains "' + key.replace(/["\\]/g, ' ') + '" and trashed = false');
    while (it2.hasNext()) {
      var f = it2.next(), n = f.getName();
      if (n.indexOf(key + ' - ') !== 0 && n !== key + '.epub') continue;
      if (n.slice(-tail.length) === tail) return { file: f, legacy: false }; // cùng nguồn, tên Việt khác
      if (!SOURCE_SUFFIX_RE_.test(n) && /\.epub$/i.test(n) && !legacy) legacy = f; // file cũ không ghi nguồn
    }
  }
  return { file: legacy, legacy: !!legacy };
}

/** File EPUB của truyện nằm thẳng trong Translated: "<tên>.epub", hoặc "<key>.epub" / "<key> - ….epub". */
function findStoryEpub_(name, key) {
  var root = DriveApp.getFolderById(prop_('TRANSLATED_FOLDER'));
  name = safe_(name);
  key = safe_(key);
  var tries = [name, key].filter(function (x) { return x; });
  for (var i = 0; i < tries.length; i++) {
    var it = root.getFilesByName(tries[i] + '.epub');
    if (it.hasNext()) return it.next();
  }
  if (!key) return null;
  var it2 = root.searchFiles('title contains "' + key.replace(/["\\]/g, ' ') + '" and trashed = false');
  while (it2.hasNext()) {
    var f = it2.next();
    if (f.getName().indexOf(key + ' - ') === 0 && /\.epub$/i.test(f.getName())) return f;
  }
  return null;
}

function findEpub_(folder) {
  var it = folder.getFilesByName(safe_(folder.getName()) + '.epub');
  if (it.hasNext()) return it.next();
  var all = folder.getFiles();
  while (all.hasNext()) {
    var f = all.next();
    if (/\.epub$/i.test(f.getName())) return f;
  }
  return null;
}

/** Đọc EPUB -> { meta: {số chương: tiêu đề}, files: {đường dẫn: blob} }. */
function readEpub_(file) {
  var files = {};
  if (file) {
    Utilities.unzip(file.getBlob().setContentType('application/zip')).forEach(function (b) {
      files[b.getName()] = b;
    });
  }
  var meta = {}, src = {};
  var mb = files[EPUB_DIR + 'gb.json'];
  if (mb) {
    try {
      var j = JSON.parse(mb.getDataAsString('UTF-8'));
      meta = j.chapters || {};
      src = j.src || {};
    } catch (e) { meta = {}; src = {}; }
  }
  return { meta: meta, src: src, files: files };
}

function sortedNums_(meta) {
  return Object.keys(meta).sort(function (a, b) {
    var d = parseFloat(a) - parseFloat(b);
    return d || (a < b ? -1 : a > b ? 1 : 0);
  });
}

function esc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function unesc_(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(+d); })
    .replace(/&amp;/g, '&');
}

/** sig: dấu vân tay nguyên văn tiếng Trung của chương (để máy dùng nguồn khác kiểm tra có cùng nội dung). */
function setChapter_(book, number, text, sig) {
  var lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  var title = (lines[0] || 'Chương ' + number).trim();
  var body = lines.map(function (l, i) {
    return i === 0 ? '<h1>' + esc_(l) + '</h1>' : '<p>' + esc_(l) + '</p>';
  }).join('\n');
  var x =
    '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n' +
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="vi" xml:lang="vi">\n' +
    '<head><meta charset="utf-8"/><title>' + esc_(title) + '</title><link rel="stylesheet" type="text/css" href="style.css"/></head>\n' +
    '<body>\n' + body + '\n</body>\n</html>\n';
  book.files[chapterPath_(number)] = Utilities.newBlob(x, 'application/xhtml+xml', chapterPath_(number));
  book.meta[number] = title;
  if (!book.src) book.src = {};
  if (sig) book.src[number] = String(sig).slice(0, 2000);
  else delete book.src[number];
}

/** Nội dung chương trong EPUB -> văn bản (mỗi dòng một đoạn, dòng đầu là tiêu đề). */
function xhtmlToText_(x) {
  var out = [];
  var re = /<(h1|h2|p)\b[^>]*>([\s\S]*?)<\/\1>/g;
  var m;
  while ((m = re.exec(x))) out.push(unesc_(m[2].replace(/<[^>]+>/g, '')));
  return out.join('\n');
}

function buildEpub_(book, title, fileName) {
  var nums = sortedNums_(book.meta);
  var id = function (n) { return 'c' + n.replace(/[^0-9A-Za-z]/g, '_'); };
  var modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  var uid = 'urn:globalbook:' + hash_(title);
  var opf =
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="vi">\n' +
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n' +
    '<dc:identifier id="bookid">' + uid + '</dc:identifier>\n<dc:title>' + esc_(title) + '</dc:title>\n' +
    '<dc:language>vi</dc:language>\n<dc:publisher>Global Book</dc:publisher>\n' +
    '<meta property="dcterms:modified">' + modified + '</meta>\n</metadata>\n<manifest>\n' +
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>\n' +
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>\n' +
    '<item id="css" href="style.css" media-type="text/css"/>\n' +
    '<item id="gbmeta" href="gb.json" media-type="application/json"/>\n' +
    nums.map(function (n) { return '<item id="' + id(n) + '" href="ch-' + n + '.xhtml" media-type="application/xhtml+xml"/>'; }).join('\n') +
    '\n</manifest>\n<spine toc="ncx">\n' +
    nums.map(function (n) { return '<itemref idref="' + id(n) + '"/>'; }).join('\n') +
    '\n</spine>\n</package>\n';
  var nav =
    '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n' +
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="vi" xml:lang="vi">\n' +
    '<head><meta charset="utf-8"/><title>' + esc_(title) + '</title></head>\n<body>\n<nav epub:type="toc" id="toc"><h1>Mục lục</h1>\n<ol>\n' +
    nums.map(function (n) { return '<li><a href="ch-' + n + '.xhtml">' + esc_(book.meta[n]) + '</a></li>'; }).join('\n') +
    '\n</ol>\n</nav>\n</body>\n</html>\n';
  var ncx =
    '<?xml version="1.0" encoding="utf-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n' +
    '<head><meta name="dtb:uid" content="' + uid + '"/></head>\n<docTitle><text>' + esc_(title) + '</text></docTitle>\n<navMap>\n' +
    nums.map(function (n, i) {
      return '<navPoint id="n' + id(n) + '" playOrder="' + (i + 1) + '"><navLabel><text>' + esc_(book.meta[n]) +
        '</text></navLabel><content src="ch-' + n + '.xhtml"/></navPoint>';
    }).join('\n') +
    '\n</navMap>\n</ncx>\n';
  var css = 'body{font-family:serif;line-height:1.6;margin:0 4%}h1{font-size:1.3em;text-align:center;margin:1.2em 0}p{text-indent:1.5em;margin:0 0 .6em}\n';
  var container =
    '<?xml version="1.0" encoding="utf-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n' +
    '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>\n</container>\n';
  var bytes = function (s) { return Utilities.newBlob(s).getBytes(); };
  var entries = [
    { name: 'mimetype', bytes: bytes('application/epub+zip'), store: true },
    { name: 'META-INF/container.xml', bytes: bytes(container) },
    { name: EPUB_DIR + 'content.opf', bytes: bytes(opf) },
    { name: EPUB_DIR + 'nav.xhtml', bytes: bytes(nav) },
    { name: EPUB_DIR + 'toc.ncx', bytes: bytes(ncx) },
    { name: EPUB_DIR + 'style.css', bytes: bytes(css) },
    { name: EPUB_DIR + 'gb.json', bytes: bytes(JSON.stringify({ chapters: book.meta, src: book.src || {} })) },
  ];
  nums.forEach(function (n) {
    var b = book.files[chapterPath_(n)];
    if (b) entries.push({ name: chapterPath_(n), bytes: b.getBytes() });
  });
  return Utilities.newBlob(zip_(entries), 'application/epub+zip', fileName);
}

/**
 * Tạo file ZIP (EPUB yêu cầu "mimetype" đứng đầu và không nén). Nén deflate bằng Utilities.gzip
 * (bỏ phần đầu/cuối gzip, lấy CRC-32 từ phần cuối) nên không phải tự tính CRC.
 */
function zip_(entries) {
  var chunks = [];
  var central = [];
  var offset = 0;
  var sb = function (v) { v &= 255; return v > 127 ? v - 256 : v; };
  var u16 = function (a, v) { a.push(sb(v), sb(v >>> 8)); };
  var u32 = function (a, v) { a.push(sb(v), sb(v >>> 8), sb(v >>> 16), sb(v >>> 24)); };
  entries.forEach(function (e) {
    var raw = e.bytes;
    var g = gzipParts_(raw);
    var data = e.store ? raw : g.data;
    var method = e.store ? 0 : 8;
    var name = Utilities.newBlob(e.name).getBytes();
    var h = [];
    u32(h, 0x04034b50); u16(h, 20); u16(h, 0x0800); u16(h, method); u16(h, 0); u16(h, 0x21);
    u32(h, g.crc); u32(h, data.length); u32(h, raw.length); u16(h, name.length); u16(h, 0);
    var c = [];
    u32(c, 0x02014b50); u16(c, 20); u16(c, 20); u16(c, 0x0800); u16(c, method); u16(c, 0); u16(c, 0x21);
    u32(c, g.crc); u32(c, data.length); u32(c, raw.length); u16(c, name.length); u16(c, 0); u16(c, 0);
    u16(c, 0); u16(c, 0); u32(c, 0); u32(c, offset);
    chunks.push(h, name, data);
    central.push(c, name);
    offset += h.length + name.length + data.length;
  });
  var cdSize = central.reduce(function (s, a) { return s + a.length; }, 0);
  var end = [];
  u32(end, 0x06054b50); u16(end, 0); u16(end, 0); u16(end, entries.length); u16(end, entries.length);
  u32(end, cdSize); u32(end, offset); u16(end, 0);
  var all = chunks.concat(central, [end]);
  var outArr = [];
  for (var i = 0; i < all.length; i++) {
    var a = all[i];
    for (var j = 0; j < a.length; j++) outArr.push(a[j]);
  }
  return outArr;
}

/** Nén deflate thô + CRC-32 từ Utilities.gzip. */
function gzipParts_(raw) {
  var gz = Utilities.gzip(Utilities.newBlob(raw)).getBytes();
  var flg = gz[3] & 255;
  var p = 10;
  if (flg & 4) p += 2 + ((gz[p] & 255) | ((gz[p + 1] & 255) << 8));
  if (flg & 8) while (gz[p++] !== 0);
  if (flg & 16) while (gz[p++] !== 0);
  if (flg & 2) p += 2;
  var n = gz.length;
  var crc = ((gz[n - 8] & 255) | ((gz[n - 7] & 255) << 8) | ((gz[n - 6] & 255) << 16) | ((gz[n - 5] & 255) << 24)) >>> 0;
  return { data: gz.slice(p, n - 8), crc: crc };
}

function hash_(s) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8);
  return d.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('').slice(0, 12);
}

/**
 * Chạy thử trong trình soạn thảo Apps Script (chọn selfTest → Run) để cấp quyền và kiểm tra cấu hình.
 * Có thử GHI vào thư mục Translated (tạo rồi xoá một file tạm): nếu lỗi "Access denied" thì tài khoản chạy script
 * không có quyền sửa thư mục đó, hoặc chưa cấp quyền Google Drive đầy đủ.
 */
function selfTest() {
  ['TOKEN', 'DICT_FOLDER', 'NER_FOLDER', 'TRANSLATED_FOLDER', 'CONFIG_FOLDER'].forEach(function (k) {
    if (!prop_(k)) throw new Error('Thiếu Script Property: ' + k);
  });
  var m = ACTIONS.manifest();
  Logger.log('Từ điển: %s file, NER: %s file, cấu hình: %s file', m.dicts.length, m.ner.length, m.config.length);
  var root = DriveApp.getFolderById(prop_('TRANSLATED_FOLDER'));
  Logger.log('Thư mục Translated: %s (chủ sở hữu: %s)', root.getName(), root.getOwner() ? root.getOwner().getEmail() : '?');
  var tmp = root.createFile('_gb_selftest.txt', 'ok ' + new Date().toISOString(), 'text/plain');
  tmp.setTrashed(true);
  Logger.log('Ghi vào Translated: OK');
}

/** Chạy một lần trong trình soạn Apps Script để cấp quyền gửi email cho Góp ý (không gửi gì). */
function authorizeMail() {
  Logger.log('Còn ' + MailApp.getRemainingDailyQuota() + ' email hôm nay; gửi đến: ' + (prop_('FEEDBACK_EMAIL') || Session.getEffectiveUser().getEmail()));
}
