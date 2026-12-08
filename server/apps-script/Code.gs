/**
 * Global Book — máy chủ trung gian Google Apps Script.
 *
 * Mục đích: ứng dụng KHÔNG biết link/ID thư mục Google Drive của chủ ứng dụng.
 * Mọi ID thư mục và Gemini API key chỉ nằm trong Script Properties (Project Settings → Script Properties):
 *
 *   TOKEN              chuỗi ngẫu nhiên dài, phải trùng với GB_PROXY_TOKEN trong GitHub Secrets
 *   DICT_FOLDER        ID thư mục từ điển QT (Names, PhienAm, Pronouns, Rule, VietPhrase)
 *   NER_FOLDER         ID thư mục NER (analyzer.zip)
 *   TRANSLATED_FOLDER  ID thư mục "Translated" chứa bản biên tập
 *   CONFIG_FOLDER      ID thư mục cấu hình (config.json, regex_rules.json, ...)
 *   GEMINI_KEYS        (tuỳ chọn) các Gemini API key, cách nhau bởi dấu phẩy hoặc xuống dòng
 *
 * Triển khai: Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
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
    return { dicts: listFiles_(prop_('DICT_FOLDER'), true), ner: listFiles_(prop_('NER_FOLDER'), true), config: listFiles_(prop_('CONFIG_FOLDER'), false) };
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
    var folder = findStoryFolder_(req.folder, req.key);
    if (!folder) return { folder: null, chapters: [] };
    var names = [];
    var it = folder.getFiles();
    while (it.hasNext()) names.push(it.next().getName());
    return { folder: folder.getName(), chapters: names };
  },

  getChapter: function (req) {
    var folder = findStoryFolder_(req.folder, req.key);
    if (!folder) return null;
    var f = findChapterFile_(folder, String(req.number || ''));
    if (!f) return null;
    return { name: f.getName(), text: f.getBlob().getDataAsString('UTF-8') };
  },

  putChapter: function (req) {
    var text = String(req.text || '');
    if (!text.trim()) throw new Error('EMPTY');
    if (text.length > MAX_TEXT) throw new Error('TOO_LARGE');
    var number = String(req.number || '').replace(/[^0-9A-Za-z.\-]/g, '');
    if (!number) throw new Error('NO_NUMBER');
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var folder = findStoryFolder_(req.folder, req.key);
      if (!folder) folder = DriveApp.getFolderById(prop_('TRANSLATED_FOLDER')).createFolder(safe_(req.folder || req.key));
      var title = safe_(String(req.title || '').replace(/^\s*chương\s*[0-9]+\s*[:：.\-]?\s*/i, ''));
      var name = 'Chương ' + number + (title ? ' - ' + title : '') + '.txt';
      var old = findChapterFile_(folder, number);
      if (old) {
        old.setContent(text);
        if (old.getName() !== name) old.setName(name);
      } else {
        folder.createFile(name, text, 'text/plain');
      }
      return { name: name };
    } finally {
      lock.releaseLock();
    }
  },

  gemini: function (req) {
    var model = String(req.model || 'gemini-2.5-flash').replace(/[^A-Za-z0-9.\-_]/g, '');
    var keys = geminiKeys_();
    if (!keys.length) throw new Error('NO_KEY');
    var start = Number(CacheService.getScriptCache().get('gk') || 0) % keys.length;
    var lastErr = '';
    for (var i = 0; i < keys.length; i++) {
      var idx = (start + i) % keys.length;
      var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + encodeURIComponent(keys[idx]), {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify(req.body || {}),
        muteHttpExceptions: true,
      });
      var code = res.getResponseCode();
      var body = res.getContentText();
      if (code === 200) {
        CacheService.getScriptCache().put('gk', String(idx), 21600);
        return JSON.parse(body);
      }
      lastErr = code + ' ' + body.slice(0, 300);
      if (code === 429 || code === 403 || code === 400 && /API_KEY|API key/i.test(body)) continue; // key khác
      break;
    }
    CacheService.getScriptCache().put('gk', String((start + 1) % keys.length), 21600);
    throw new Error(lastErr || 'GEMINI_ERROR');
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

function stripKeys_(text) {
  try {
    var obj = JSON.parse(text);
    delete obj.api_keys;
    if (obj.gemini) { delete obj.gemini.api_keys; delete obj.gemini.api_key; }
    return JSON.stringify(obj, null, 2);
  } catch (e) {
    return '{}';
  }
}

function geminiKeys_() {
  var raw = prop_('GEMINI_KEYS');
  var keys = raw.split(/[\s,;]+/).filter(function (k) { return k.length > 20; });
  if (keys.length) return keys;
  try {
    var f = firstFile_(DriveApp.getFolderById(prop_('CONFIG_FOLDER')), 'config.json');
    var obj = JSON.parse(f.getBlob().getDataAsString('UTF-8'));
    var arr = obj.api_keys || (obj.gemini && (obj.gemini.api_keys || [obj.gemini.api_key])) || [];
    return arr.filter(function (k) { return typeof k === 'string' && k.length > 20; });
  } catch (e) {
    return [];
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

function hash_(s) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8);
  return d.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('').slice(0, 12);
}

/** Chạy thử trong trình soạn thảo Apps Script để cấp quyền và kiểm tra cấu hình. */
function selfTest() {
  ['TOKEN', 'DICT_FOLDER', 'NER_FOLDER', 'TRANSLATED_FOLDER', 'CONFIG_FOLDER'].forEach(function (k) {
    if (!prop_(k)) throw new Error('Thiếu Script Property: ' + k);
  });
  var m = ACTIONS.manifest();
  Logger.log('Từ điển: %s file, NER: %s file, cấu hình: %s file', m.dicts.length, m.ner.length, m.config.length);
  Logger.log('Gemini keys: %s', geminiKeys_().length);
  UrlFetchApp.fetch('https://www.google.com', { muteHttpExceptions: true });
}
