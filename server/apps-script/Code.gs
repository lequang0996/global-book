/**
 * Global Book — máy chủ trung gian Google Apps Script.
 *
 * Mục đích: ứng dụng KHÔNG biết link/ID thư mục Google Drive của chủ ứng dụng.
 * Mọi ID thư mục chỉ nằm trong Script Properties (Project Settings → Script Properties):
 *
 *   TOKEN              chuỗi ngẫu nhiên dài, phải trùng với GB_PROXY_TOKEN trong GitHub Secrets
 *   DICT_FOLDER        ID thư mục từ điển QT (Names, PhienAm, Pronouns, Rule, VietPhrase)
 *   NER_FOLDER         ID thư mục NER (analyzer.zip hoặc thư mục model/ chứa lac_weights.bin, word.dic, tag.dic, q2b.dic)
 *   CONFIG_FOLDER      ID thư mục cấu hình (config.json, regex_rules.json, ...)
 *   VOICES_FOLDER      ID thư mục giọng đọc Piper (<giọng>.onnx + <giọng>.onnx.json)
 *   FEEDBACK_EMAIL     (tuỳ chọn) email nhận góp ý; bỏ trống = email của tài khoản chạy script
 *
 * Triển khai: Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
 * Gemini KHÔNG đi qua đây: người dùng tự nhập API key trong ứng dụng.
 * Truyện / bản biên tập KHÔNG được gửi lên Drive: chúng chỉ nằm trên máy người dùng.
 * Xem hướng dẫn chi tiết ở server/apps-script/HUONG-DAN.md.
 */

var CONFIG_FILES = ['config.json', 'regex_rules.json', 'tu_cum_thay_the.json', 'cum_ngoai_le.json', 'prompt_bien_tap.txt'];
var APPENDABLE = ['tu_cum_thay_the.json', 'regex_rules.json', 'cum_ngoai_le.json'];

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
    var report = req.kind === 'report'; // báo cáo nội dung AI từ trình đọc
    var opt = { name: report ? 'Global Book - Báo cáo nội dung' : 'Global Book - Góp ý', attachments: atts };
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact)) opt.replyTo = contact;
    MailApp.sendEmail(to, (report ? '[Global Book] Báo cáo nội dung AI: ' : '[Global Book] Góp ý: ') + first, body, opt);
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

function hash_(s) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8);
  return d.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('').slice(0, 12);
}

/** Chạy thử trong trình soạn thảo Apps Script (chọn selfTest → Run) để cấp quyền và kiểm tra cấu hình. */
function selfTest() {
  ['TOKEN', 'DICT_FOLDER', 'NER_FOLDER', 'CONFIG_FOLDER'].forEach(function (k) {
    if (!prop_(k)) throw new Error('Thiếu Script Property: ' + k);
  });
  var m = ACTIONS.manifest();
  Logger.log('Từ điển: %s file, NER: %s file, cấu hình: %s file', m.dicts.length, m.ner.length, m.config.length);
}

/** Chạy một lần trong trình soạn Apps Script để cấp quyền gửi email cho Góp ý (không gửi gì). */
function authorizeMail() {
  Logger.log('Còn ' + MailApp.getRemainingDailyQuota() + ' email hôm nay; gửi đến: ' + (prop_('FEEDBACK_EMAIL') || Session.getEffectiveUser().getEmail()));
}
