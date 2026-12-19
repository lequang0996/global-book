#!/usr/bin/env node
/**
 * flow_check: chạy các luồng chính của app trên máy/máy ảo Android (bản APK quảng cáo test, có gỡ lỗi WebView).
 * Điều khiển giao diện qua DevTools của WebView (adb forward) và móc window.__gbTest (src/testHook.ts).
 *
 *   node tools/flow_check.mjs [--out android/app/build/crash_check/flow.json] [--serial emulator-5554]
 *
 * Mỗi bước ghi ok / warn / fail vào flow.json (crash_check.py device đọc và đưa vào tóm tắt).
 * fail = lỗi của app (màn hình không hiện, app chết, lỗi JS chưa bắt); warn = phụ thuộc mạng/trang nguồn/máy ảo
 * (trang có Cloudflare đòi xác minh, máy ảo không có giọng TTS, không có quảng cáo test...).
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const OUT = opt('--out', 'android/app/build/crash_check/flow.json');
const SERIAL = opt('--serial', '');
const PKG = 'com.fws.globalbook';
const PORT = 9333;

const steps = [];
const jsErrors = [];
const log = (s) => console.log(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(...a) {
  try {
    return execFileSync('adb', [...(SERIAL ? ['-s', SERIAL] : []), ...a], { encoding: 'utf8', timeout: 60000 }).trim();
  } catch (e) {
    return String(e.stdout || '').trim();
  }
}
const alive = () => !!adb('shell', 'pidof', PKG);
/** Lý do app chết, đọc từ logcat (ActivityManager / lowmemorykiller). */
function deathReason() {
  const lines = adb('logcat', '-d', '-v', 'brief', '-t', '3000').split('\n');
  const hit = lines.filter((l) => l.includes(PKG) && /Killing|has died|lowmemorykiller|Force stopping|crash/i.test(l) && !/am force-stop|Force stopping .* from pid/i.test(l));
  return hit.length ? hit[hit.length - 1].replace(/^\S+\s*/, '').slice(0, 220) : '';
}

// ---------------------------------------------------------------- CDP
let ws = null;
let seq = 0;
const pending = new Map();

async function connect() {
  ws?.close();
  ws = null;
  for (let k = 0; k < 30; k++) {
    const pid = adb('shell', 'pidof', PKG).split(/\s+/)[0];
    // máy ảo: hệ thống có thể giết app khi tiến trình Google Play Services chết (FontsProvider "dying proc"): mở lại
    if (!pid && k % 5 === 4) adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
    if (pid) {
      adb('forward', '--remove', `tcp:${PORT}`);
      adb('forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`);
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
        const page = list.find((p) => p.url.startsWith('https://localhost'));
        if (page) {
          ws = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
          ws.onmessage = (e) => {
            const m = JSON.parse(e.data);
            if (m.id && pending.has(m.id)) {
              pending.get(m.id)(m);
              pending.delete(m.id);
            } else if (m.method === 'Runtime.exceptionThrown') {
              const d = m.params.exceptionDetails;
              jsErrors.push(String(d.exception?.description || d.text).split('\n').slice(0, 3).join(' | ').slice(0, 300));
            }
          };
          await send('Runtime.enable');
          return true;
        }
      } catch {
        /* thử lại */
      }
    }
    await sleep(2000);
  }
  return false;
}

function send(method, params = {}, ms = 0) {
  return new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => pending.has(id) && (pending.delete(id), rej(new Error('CDP timeout ' + method))), alive() ? ms || 90000 : 5000);
  });
}

/** Chạy biểu thức JS trong app (có await), trả về giá trị. */
async function ev(expr, ms = 0) {
  const m = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true }, ms);
  if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description?.split('\n')[0] || 'JS error');
  return m.result?.result?.value;
}

async function waitFor(expr, ms, every = 1000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {
      /* chưa sẵn sàng */
    }
    await sleep(every);
  }
  return null;
}

/** Bấm nút có chữ (hoặc aria-label) khớp regex. */
const clickText = (re) =>
  ev(`const re=${re};const b=[...document.querySelectorAll('button,a,[role=button]')].find(e=>e.offsetParent!==null&&!e.disabled&&(re.test(e.textContent.trim())||re.test(e.getAttribute('aria-label')||'')));if(!b)return false;b.click();return true;`);

const T = 'window.__gbTest';

async function step(name, fn, { soft = false } = {}) {
  log(`== ${name}`);
  const before = jsErrors.length;
  let res;
  try {
    const r = await fn();
    res = r === undefined || r === true ? { s: 'ok' } : typeof r === 'string' ? { s: 'ok', d: r } : r;
  } catch (e) {
    res = { s: soft ? 'warn' : 'fail', d: String(e.message || e).slice(0, 300) };
  }
  if (!alive()) {
    const why = deathReason();
    // bị hệ thống giết vì một tiến trình khác chết = máy ảo; không rõ lý do = lỗi của app
    res = { s: why && /dying proc|low memory|lmk/i.test(why) ? 'warn' : 'fail', d: 'app không còn chạy sau bước này' + (why ? ` (${why})` : '') + (res.d ? ` (${res.d})` : '') };
    adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
    await connect();
    await waitFor(`return !!${T}`, 30000);

  } else if (!ws || ws.readyState !== 1) {
    await connect();
  }
  const errs = jsErrors.slice(before);
  if (errs.length) res.d = (res.d ? res.d + '; ' : '') + `lỗi JS: ${errs.join(' / ')}`;
  steps.push({ name, ...res });
  log(`   ${res.s}${res.d ? ' - ' + res.d : ''}`);
  return res.s !== 'fail';
}
const warn = (d) => ({ s: 'warn', d });
const fail = (d) => {
  throw new Error(d);
};

// ---------------------------------------------------------------- luồng
const ZH = [1, 2, 3]
  .map((n) => `第${n}章 测试章节${n}\n` + Array.from({ length: 30 }, (_, i) => `林凡走进青云宗的大殿，长老看着他说道：“第${i + 1}次试炼开始了，你准备好了吗？”`).join('\n'))
  .join('\n\n');

async function main() {
  adb('shell', 'am', 'force-stop', PKG);
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
  if (!(await connect())) {
    steps.push({ name: 'Kết nối DevTools của WebView', s: 'fail', d: 'không kết nối được (APK thiếu -PwebDebug=true?)' });
    return;
  }
  await waitFor(`return !!${T}`, 30000);


  await step('Chọn ngôn ngữ + bỏ qua giới thiệu', async () => {
    if (await waitFor(`return !!document.querySelector('.lang-card')`, 15000)) {
      await ev(`[...document.querySelectorAll('.lang-card')].find(e=>/Tiếng Việt/.test(e.textContent))?.click();return 1`);
      await sleep(500);
      if (!(await clickText('/^Tiếp tục$/'))) fail('không thấy nút Tiếp tục');
      await sleep(1500);
      for (let k = 0; k < 6 && (await clickText('/^Bỏ qua$/')); k++) await sleep(800);
    }
    let note;
    if ((await ev(`return ${T}.settings().uiLang`)) !== 'vi') {
      // các lần mở lạnh trước đó đã lưu ngôn ngữ đoán theo máy, popup không hiện lại: chọn tiếng Việt như trong Cài đặt
      await ev(`${T}.patchSettings({uiLang:'vi'});return 1`);
      note = 'popup đã qua ở lần mở trước, đặt tiếng Việt';
    }
    await sleep(800);
    for (let k = 0; k < 6 && (await clickText('/^Bỏ qua$/')); k++) await sleep(800);
    if ((await ev(`return ${T}.settings().uiLang`)) !== 'vi') fail('không đặt được tiếng Việt');
    if (!(await waitFor(`return /Tiểu thuyết|Thư viện/.test(document.body.innerText)`, 5000))) fail('giao diện không chuyển sang tiếng Việt');
    return note;
  });

  await step('Màn chọn chế độ đọc (mở app) -> Tiểu thuyết -> icon nhà', async () => {
    await ev(`${T}.goHub();return 1`);
    if (!(await waitFor(`return document.querySelectorAll('.hub-card').length===3`, 10000))) fail('màn chọn chế độ không có 3 thẻ');
    await ev(`document.querySelector('[data-mode=manga]').click();return 1`);
    await sleep(800);
    if ((await ev(`return ${T}.route().name`)) !== 'hub') fail('thẻ đang phát triển không được mở trang khác');
    await ev(`document.querySelector('[data-mode=novel]').click();return 1`);
    if (!(await waitFor(`return !!document.querySelector('.lib-head')&&!!document.querySelector('.tabbar')`, 5000))) fail('Tiểu thuyết không mở Thư viện');
    await ev(`document.querySelector('.lib-home').click();return 1`);
    if (!(await waitFor(`return ${T}.route().name==='hub'`, 5000))) fail('icon nhà không về màn chọn chế độ');
    await ev(`${T}.goTab({name:'library'});return 1`);
  });

  await step('Menu -> Góp ý (mở form, đếm từ; không gửi)', async () => {
    await ev(`document.querySelector('.hd-menu-btn').click();return 1`);
    await sleep(500);
    if (!(await clickText('/^Góp ý$/'))) fail('menu không có Góp ý');
    if (!(await waitFor(`return !!document.querySelector('.fb-text')`, 5000))) fail('form góp ý không mở');
    const n = await ev(`const ta=document.querySelector('.fb-text');ta.value='một hai ba';ta.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,300));return document.querySelector('.fb-count').innerText`);
    if (!/^3\//.test(n)) fail(`đếm từ sai: ${n}`);
    await ev(`${T}.back();return 1`);
    return n;
  });

  await step('Báo cáo nội dung AI (mở hộp, chọn lý do; không gửi)', async () => {
    await ev(`${T}.report({story:'Thử',chapter:'1 Thử',version:'Biên tập',excerpt:'một đoạn thử'});return 1`);
    if (!(await waitFor(`return document.querySelectorAll('.rp-opt').length===6`, 5000))) fail('hộp báo cáo không mở / thiếu lý do');
    const off = await ev(`return document.querySelector('.sheet .btn-primary').disabled`);
    if (!off) fail('chưa chọn lý do mà nút gửi đã bật');
    const on = await ev(`document.querySelector('.rp-opt').click();await new Promise(r=>setTimeout(r,300));return !document.querySelector('.sheet .btn-primary').disabled`);
    if (!on) fail('chọn lý do rồi mà nút gửi vẫn tắt');
    await ev(`${T}.report(null);return 1`);
    return 'ok';
  });

  await step('Các tab chính', async () => {
    for (const r of ['premium', 'stones', 'settings', 'online', 'library']) {
      await ev(`${T}.goTab({name:'${r}'});return 1`);
      await sleep(1500);
      const ok = await ev(`return !!document.querySelector('.page, main') && document.body.innerText.length > 20`);
      if (!ok) fail(`tab ${r} trống`);
    }
  });

  await step('Tải từ điển + model (proxy Drive)', async () => {
    const r = await waitFor(`const s=${T}.res();return s.state==='ready'||s.state==='error'?s:null`, 8 * 60000, 3000);
    if (!r) return warn('chưa xong sau 8 phút');
    if (r.state === 'error') return warn('lỗi tải: ' + r.error);
  }, { soft: true });

  let fileId = null;
  await step('Nhập truyện TXT (3 chương tiếng Trung)', async () => {
    const st = await ev(`const s=await ${T}.importText('flow-test.txt', ${JSON.stringify(ZH)});await ${T}.refreshStories();return {id:s.id,n:(await ${T}.chapters(s.id)).length}`);
    fileId = st.id;
    if (st.n !== 3) fail(`tách được ${st.n} chương`);
    await ev(`${T}.go({name:'story',id:'${fileId}'});return 1`);
    if (!(await waitFor(`return document.body.innerText.includes('flow-test')`, 10000))) fail('trang truyện không hiện');
  });

  if (fileId) {
    await step('Mục lục: sắp xếp tăng / giảm dần', async () => {
      await ev(`${T}.go({name:'story',id:'${fileId}'});return 1`);
      await waitFor(`return document.querySelector('.chl-sort')?1:0`, 8000, 500);
      const firstNum = `return document.querySelector('.chl-list .chx-n')?.textContent||''`;
      const a = await ev(firstNum);
      await ev(`document.querySelector('.chl-sort').click();return 1`);
      await sleep(600);
      const b = await ev(firstNum);
      await ev(`document.querySelector('.chl-sort').click();return 1`);
      await sleep(400);
      if (a === b) fail(`thứ tự không đổi (${a})`);
      return `${a} -> ${b}`;
    }, { soft: true });

    await step('Trình đọc: convert chương 1 và 2', async () => {
      for (const idx of [0, 1]) {
        await ev(`${T}.go({name:'reader',id:'${fileId}',idx:${idx}});return 1`);
        const n = await waitFor(`const p=document.querySelectorAll('.reader-body p[data-line]');return p.length>5?p.length:0`, 60000);
        if (!n) fail(`chương ${idx + 1} không hiện nội dung`);
        await ev(`${T}.back();return 1`);
        await sleep(800);
      }
    });

    await step('Biên tập trên máy (HachimiMT) chương 1', async () => {
      if (!(await ev(`return ${T}.mtReady()`))) return warn('chưa có HachimiMT (hachimi.zip chưa có trong thư mục NER trên Drive)');
      const t0 = Date.now();
      await ev(`${T}.editMt('${fileId}',0);return 1`);
      const r = await waitFor(`const e=await ${T}.edited('${fileId}',0);if(e&&e.length)return e.slice(0,3).join(' | ');const er=${T}.editError();return er?'ERR '+er:null`, 5 * 60000, 2000);
      if (!r) fail('không biên tập xong sau 5 phút');
      if (r.startsWith('ERR ')) fail(r);
      return `${((Date.now() - t0) / 1000).toFixed(1)} s: ${r.slice(0, 160)}`;
    }, { soft: true });

    await step('Biên tập: tên riêng nằm trong thành ngữ không bị thay (見獵心喜 ≠ tên 獵心喜)', async () => {
      if (!(await ev(`return ${T}.mtReady()`))) return warn('chưa có HachimiMT');
      const out = await ev(`return (await ${T}.mtLines(['看到这么多宝物，他不由得見獵心喜，立刻出手。'], {'獵心喜':'Liệp Tâm Hỉ','林凡':'Lâm Phàm'}))[0]`, 120000);
      if (/Liệp Tâm Hỉ/i.test(out)) fail('thành ngữ bị thay tên: ' + out);
      return out;
    }, { soft: true });

    await step('Sửa chữ riêng (bôi đen -> Sửa): áp cho bản biên tập', async () => {
      const out = await ev(`return await ${T}.fixTest()`);
      if (out !== 'x flow-fix-b y') fail('kết quả ' + out);
    });

    // bản APK thử (flow_check chỉ chạy trên bản này) cố ý KHÔNG chặn chụp / quay màn hình; bản Play vẫn chặn (guard.ts setSecure)
    await step('Bản APK thử không chặn chụp màn hình trong trình đọc (FLAG_SECURE tắt)', async () => {
      const secure = () => /FLAG_SECURE|\bSECURE\b/.test(adb('shell', 'dumpsys', 'window', 'windows').split('\n').filter((l) => /com\.fws\.globalbook|mAttrs|fl=/.test(l)).join(' '));
      await ev(`${T}.go({name:'reader',id:'${fileId}',idx:0});return 1`);
      await waitFor(`return document.querySelectorAll('.reader-body p[data-line]').length>5`, 30000);
      await sleep(1000);
      const inReader = secure();
      await ev(`${T}.back();return 1`);
      await sleep(1500);
      const after = secure();
      if (inReader || after) fail('bản APK thử vẫn bật FLAG_SECURE');
    });

    await step('Sắp lại trật tự câu: nút trên thanh trình đọc (tắt rồi bật lại, chương vẫn hiện đủ)', async () => {
      await ev(`${T}.go({name:'reader',id:'${fileId}',idx:0});return 1`);
      await waitFor(`return document.querySelectorAll('.reader-body p[data-line]').length>5`, 30000);
      await ev(`document.querySelector('.reader-body')?.click();return 1`);
      await sleep(800);
      const sel = `document.querySelector('.rd-top button[aria-pressed]')`;
      const before = await ev(`return ${sel}?.getAttribute('aria-pressed')||''`);
      if (!before) return fail('không thấy nút sắp lại trật tự câu trên thanh trình đọc');
      for (let k = 0; k < 2; k++) {
        await ev(`${sel}?.click();return 1`);
        await sleep(2500);
        const n = await ev(`return document.querySelectorAll('.reader-body p[data-line]').length`);
        if (n <= 5) fail(`chương còn ${n} đoạn sau khi bấm nút sắp câu`);
      }
      const after = await ev(`return ${sel}?.getAttribute('aria-pressed')||''`);
      if (after !== before) fail(`nút sắp câu không về trạng thái cũ (${before} -> ${after})`);
      await ev(`${T}.back();return 1`);
    });

    await step('Kiểm tra môi trường (root / hook / chữ ký app)', async () => {
      const r = await ev(`return JSON.stringify(${T}.integrity())`);
      return `kết quả: ${r} (bản APK thử không chặn kim cương thưởng)`;
    }, { soft: true });

    await step('Nghe (TTS) trong trình đọc', async () => {
      await ev(`${T}.go({name:'reader',id:'${fileId}',idx:0});return 1`);
      await waitFor(`return document.querySelectorAll('.reader-body p[data-line]').length>5`, 30000);
      await ev(`document.querySelector('.reader-body')?.click();return 1`);
      await sleep(800);
      if (!(await clickText('/^Nghe$/'))) return warn('không thấy nút Nghe');
      await sleep(5000);
      await clickText('/^Dừng đọc$/');
      await sleep(1000);
      await ev(`${T}.back();return 1`);
    }, { soft: true });

    await step('Quảng cáo xen kẽ (chuyển chương thứ 50)', async () => {
      if ((await ev(`return ${T}.settings().tier`)) !== 'free') return 'gói Pro (bản APK thử): không có quảng cáo, bỏ qua';
      // đặt số đếm 49 rồi bấm "Chương sau": lần thứ 50 phải hiện quảng cáo xen kẽ (test)
      await ev(`${T}.patchSettings({interChapters:49,lastInter:0,lastAppOpen:0,launches:5});${T}.go({name:'reader',id:'${fileId}',idx:0});return 1`);
      await waitFor(`return document.querySelectorAll('.reader-body p[data-line]').length>5`, 30000);
      await sleep(4000); // quảng cáo xen kẽ được tải sẵn sau banner
      await ev(`document.querySelector('.reader-body')?.scrollTo?.(0,1e9);window.scrollTo(0,1e9);return 1`);
      await sleep(800);
      if (!(await clickText('/Chương sau/'))) return warn('không thấy nút Chương sau');
      await sleep(8000);
      const top = adb('shell', 'dumpsys', 'activity', 'activities').split('\n').filter((l) => /topResumedActivity|mResumedActivity/.test(l)).join(' ');
      const count = await ev(`return ${T}.settings().interChapters`).catch(() => null);
      adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
      await sleep(2000);
      if (!alive()) adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
      await connect();
      await ev(`${T}.go({name:'library'});return 1`).catch(() => 0);
      if (/AdActivity/.test(top)) return 'quảng cáo đã hiện';
      return count === 0 ? 'đã gọi hiện quảng cáo (máy ảo không có quảng cáo test)' : warn(`không hiện quảng cáo (số đếm ${count})`);
    }, { soft: true });

    await step('Quảng cáo khi nghe TTS đủ 1 giờ (tạm dừng, xem xong đọc tiếp)', async () => {
      if ((await ev(`return ${T}.settings().tier`)) !== 'free') return 'gói Pro (bản APK thử): không có quảng cáo, bỏ qua';
      await ev(`${T}.patchSettings({lastInter:0,lastAppOpen:0,launches:5});${T}.go({name:'reader',id:'${fileId}',idx:0});return 1`);
      await waitFor(`return document.querySelectorAll('.reader-body p[data-line]').length>5`, 30000);
      await ev(`document.querySelector('.reader-body')?.click();return 1`);
      await sleep(800);
      if (!(await clickText('/^Nghe$/'))) return warn('không thấy nút Nghe');
      if (!(await waitFor(`return ${T}.tts()==='playing'`, 10000))) return warn('TTS không phát (máy ảo không có giọng đọc)');
      await ev(`${T}.setTtsListen(3599000);return 1`);
      const paused = await waitFor(`return ${T}.tts()==='paused'`, 30000);
      await sleep(5000);
      const top = adb('shell', 'dumpsys', 'activity', 'activities').split('\n').filter((l) => /topResumedActivity|mResumedActivity/.test(l)).join(' ');
      adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); // đóng quảng cáo
      await sleep(3000);
      if (!alive()) adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
      await connect();
      const again = await waitFor(`return ${T}.tts()==='playing'`, 15000);
      await clickText('/^Dừng đọc$/');
      await ev(`${T}.go({name:'library'});return 1`).catch(() => 0);
      if (!paused) return warn('TTS không tạm dừng khi đủ 1 giờ (quảng cáo chưa tải xong?)');
      if (!again) fail('xem quảng cáo xong TTS không đọc tiếp');
      return /AdActivity/.test(top) ? 'tạm dừng, hiện quảng cáo, đọc tiếp' : 'tạm dừng và đọc tiếp (máy ảo không thấy quảng cáo test)';
    }, { soft: true });

    await step('Xuất EPUB', async () => {
      await ev(`${T}.patchSettings({stones:5000});${T}.go({name:'story',id:'${fileId}'});return 1`);
      await sleep(1500);
      if (!(await clickText('/Xuất file EPUB/'))) return warn('không thấy nút Xuất file EPUB');
      await sleep(1500);
      await clickText('/kim cương|Xuất|Đồng ý|OK/i');
      await sleep(6000);
      adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); // đóng bảng chia sẻ của Android
      await sleep(1500);
    }, { soft: true });
  }

  // Nguồn online: duyệt; nguồn đầu tiên trả được danh sách thì thêm truyện vào thư viện và đọc chương 1.
  // Trang đòi xác minh thì WebView hiện toàn màn hình: đóng bằng nút back (xác minh là việc của người dùng).
  let webId = null;
  for (const [name, url, cf] of [['sto9', 'https://sto9.com/', false], ['69shuba', 'https://www.69shuba.com/', true], ['twkan', 'https://twkan.com/', true], ['ixdzs', 'https://ixdzs.tw/', true], ['ixdzs8', 'https://ixdzs8.com/', true], ['sto55', 'https://sto55.com/', true], ['xbanxia', 'https://www.xbanxia.cc/', false], ['piaotia', 'https://www.ptwxz.com/', false], ['lwxs', 'https://www.lwxs.com/', false], ['kanunu8', 'https://www.kanunu8.com/', false]]) {
    await step(`Nguồn ${name}${cf ? ' (WebView ẩn)' : ''}`, async () => {
      const src = await ev(`const s=await ${T}.addSource('${url}');return s.id`);
      await ev(`${T}.go({name:'online',source:'${src}'});return 1`);
      // trang chặn máy ảo / Cloudflare thì không bao giờ có danh sách: chờ ngắn (trước đây 60 giây mỗi trang, ~6 phút mỗi lần chạy)
      const n = await waitFor(`return document.querySelectorAll('.book').length`, cf ? 30000 : 20000, 2000);
      if (!n) {
        if (cf) adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
        await sleep(2000);
        if (!(await connect())) fail('mất kết nối WebView');
        await ev(`${T}.goTab({name:'library'});return 1`);
        return warn('không có danh sách (trang chặn máy ảo hoặc Cloudflare đòi xác minh)');
      }
      // số chương đọc được từ mục lục thật (第X章 / "1.Tên" / có quyển): thiếu nhiều thì trang đã đổi cách ghi tên chương
      let numInfo = '';
      let numWarn = '';
      try {
        const r = await ev(`return await ${T}.tocCheck('${url}')`, 120000);
        if (r && r.total) {
          numInfo = `, mục lục ${r.numbered}/${r.total} chương có số`;
          if (r.numbered < r.total * 0.8) numWarn = `chỉ ${r.numbered}/${r.total} chương nhận ra số chương (${r.book}): ${r.miss.join(' | ')}`;
        }
      } catch (e) {
        numInfo = `, không đọc được mục lục (${String(e).slice(0, 80)})`;
      }
      if (numWarn) return warn(`${n} truyện, ${numWarn}`);
      if (webId) return `${n} truyện${numInfo}`;
      await ev(`document.querySelectorAll('.book')[0].click();return 1`);
      if (!(await waitFor(`return [...document.querySelectorAll('button')].some(b=>/Thêm vào thư viện/.test(b.textContent)&&!b.disabled)`, 60000))) return warn(`${n} truyện, nhưng không mở được thông tin truyện`);
      await clickText('/Thêm vào thư viện/');
      webId = await waitFor(`const s=${T}.stories().find(s=>s.kind!=='file');return s?s.id:null`, 90000, 2000);
      if (!webId) return warn(`${n} truyện, nhưng không thêm được truyện vào thư viện`);
      await ev(`${T}.go({name:'reader',id:'${webId}',idx:0});return 1`);
      if (!(await waitFor(`return document.querySelectorAll('.reader-body p[data-line]').length>3`, 90000, 2000))) return warn(`${n} truyện, đã thêm vào thư viện, nhưng chương 1 không tải được`);
      await ev(`${T}.back();return 1`);
      return `${n} truyện, đã thêm 1 truyện và đọc chương 1${numInfo}`;
    }, { soft: true });
  }

  if (webId) {
    await step('Tải 3 chương + chuyển nền giữa chừng', async () => {
      const n = await ev(`return ${T}.download('${webId}',3)`);
      await sleep(2500);
      adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
      await sleep(4000);
      adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
      await sleep(3000);
      if (!(await connect())) fail('mất kết nối WebView sau khi trở lại');
      const j = await waitFor(`const j=${T}.dlJobs()['${webId}'];return j&&j.state!=='running'&&j.state!=='queued'?j:null`, 120000, 2000);
      if (!j) return warn(`tải ${n} chương chưa xong sau 2 phút: ${JSON.stringify(await ev(`return ${T}.dlJobs()['${webId}']||null`))}`);
      if (!j.done) return warn(`không tải được chương nào (${j.failed} lỗi: trang đòi xác minh hoặc chặn máy ảo)`);
      return `${j.done}/${j.total} chương tải xong` + (j.failed ? `, ${j.failed} lỗi` : '');
    }, { soft: true });
  }

  await step('Chính sách quyền riêng tư hiện trong app', async () => {
    await ev(`${T}.go({name:'policy'});return 1`);
    const n = await waitFor(`const a=document.querySelector('.policy');return a&&a.innerText.length>500?a.querySelectorAll('h2').length:null`, 30000, 1000);
    await ev(`${T}.back();return 1`);
    if (!n) return warn('không tải được nội dung chính sách (mạng của máy ảo?)');
    return `${n} mục`;
  }, { soft: true });

  await step('Menu Tải xuống: lượt tải trong ngày + danh sách truyện', async () => {
    await ev(`${T}.goTab({name:'library'});return 1`);
    await sleep(1200);
    const opened = await ev(`const b=document.querySelector('.hd-menu-btn,[aria-haspopup]');if(!b)return false;b.click();return true`);
    if (!opened) return warn('không thấy nút menu ở thanh trên');
    await sleep(600);
    if (!(await clickText('/^Tải xuống/'))) return warn('menu không có mục Tải xuống');
    const txt = await waitFor(`const s=document.querySelector('.sheet');return s&&/Lượt tải hôm nay|Gói Pro/.test(s.innerText)?s.innerText.slice(0,160):null`, 8000, 500);
    if (!txt) return warn('màn Tải xuống không hiện lượt tải');
    await ev(`document.querySelector('.sheet-x')?.click();return 1`);
    return txt.replace(/\n/g, ' | ');
  }, { soft: true });

  await step('Menu Thống kê: thời gian đọc + số chương đã đọc (khoá gói Free)', async () => {
    await ev(`${T}.goTab({name:'library'});return 1`);
    await sleep(1000);
    await ev(`document.querySelector('.hd-menu-btn')?.click();return 1`);
    await sleep(600);
    if (!(await clickText('/^Thống kê/'))) return warn('menu không có mục Thống kê');
    const txt = await waitFor(`const s=document.querySelector('.sheet');return s&&/Tổng thời gian đọc|dành cho gói/.test(s.innerText)?s.innerText.slice(0,160):null`, 8000, 500);
    await ev(`document.querySelector('.sheet-x')?.click();return 1`);
    if (!txt) fail('màn Thống kê không hiện');
    return txt.replace(/\n/g, ' | ');
  }, { soft: true });

  await step('Thư viện: bộ lọc Đang ra / Đã full / Từ máy, danh sách theo hàng', async () => {
    await ev(`${T}.goTab({name:'library'});return 1`);
    await sleep(1200);
    const rows = await ev(`return document.querySelectorAll('.lib-row').length`);
    const chips = await ev(`return [...document.querySelectorAll('[data-lib-filter]')].map(b=>b.textContent.trim()).join(',')`);
    if (!(await clickText('/^Từ máy/'))) return warn(`không thấy bộ lọc Từ máy (${chips})`);
    await sleep(800);
    const local = await ev(`return document.querySelectorAll('.lib-row').length`);
    await clickText('/^Tất cả$/');
    if (!rows) fail('thư viện không có hàng truyện (.lib-row)');
    return `${rows} truyện, lọc Từ máy còn ${local}`;
  }, { soft: true });

  if (fileId) {
    await step('Phân tích Names cả truyện + tên bỏ qua (Từ điển riêng)', async () => {
      const n = await ev(`return await ${T}.autoNames('${fileId}')`, 240000);
      if (n < 0) return warn('không thấy truyện để phân tích tên');
      const sk = await ev(`return (await ${T}.skipped('${fileId}')).length`);
      return `lưu ${n} tên mới, ${sk} tên bỏ qua`;
    }, { soft: true });

    await step('Trang truyện: một nút gộp (Names + biên tập) ghi số chương x/y từng bước', async () => {
      await ev(`${T}.go({name:'story',id:'${fileId}'});return 1`);
      const t = await waitFor(`const b=[...document.querySelectorAll('.action.pipe [data-pipe]')].map(x=>x.dataset.pipe+' '+x.dataset.count);return b.length?b.join(' · '):null`, 8000, 500);
      const n = await ev(`return document.querySelectorAll('.action.pipe').length`);
      if (n !== 1) fail(`trang truyện có ${n} nút gộp (cần 1)`);
      return t || warn('không thấy tiến độ x/y trên nút');
    }, { soft: true });

    await step('Menu: chỉ còn mục Tải xuống (gồm cả 3 bước)', async () => {
      await ev(`${T}.goTab({name:'library'});return 1`);
      await sleep(800);
      await ev(`document.querySelector('.hd-menu-btn').click();return 1`);
      await sleep(500);
      const items = await ev(`return [...document.querySelectorAll('.hd-drop button')].map(b=>b.innerText.split('\\n')[0].trim())`);
      await ev(`document.querySelector('.hd-menu-btn').click();return 1`);
      if (items.some((x) => /^Biên tập$|^Phân tích Names$/.test(x))) fail(`menu còn mục cũ: ${items.join(', ')}`);
      return items.join(', ');
    }, { soft: true });
  }

  await step('Gói: đổi gói trên bản APK thử (free → ultimate → pro), thẻ Ultimate', async () => {
    await ev(`await ${T}.setTestTier('ultimate');return 1`);
    const t1 = await ev(`return ${T}.settings().tier`);
    await ev(`${T}.go({name:'premium'});return 1`);
    await sleep(1500);
    const ult = await ev(`return !!document.querySelector('.plan.ultimate')`);
    const sw = await ev(`return !!document.querySelector('[data-test-tier]')`);
    await ev(`await ${T}.setTestTier('ultimate');${T}.back();return 1`);
    if (t1 !== 'ultimate') fail(`đổi sang ultimate không được (${t1})`);
    if (!ult) fail('không thấy thẻ gói Ultimate');
    return `ultimate ok, thẻ Ultimate ${ult ? 'có' : 'không'}, công tắc đổi gói ${sw ? 'có' : 'không'}`;
  }, { soft: true });

  // Giọng đọc mới (tiếng Việt, gói Pro): mã chạy (ONNX Runtime + KorvaTTS) đóng thẳng trong app, chỉ model tải sau:
  // tải model (kho cache của CI), nạp, đọc thử một câu. App tắt khi đọc = lỗi của app.
  await step('Giọng đọc mới: tải model, nạp, đọc thử', async () => {
    await ev(`${T}.goTab({name:'settings'});return 1`);
    await sleep(1200);
    const st = await ev(`return await ${T}.voiceStatus()`).catch((e) => ({ error: String(e) }));
    await ev(`${T}.goTab({name:'library'});return 1`);
    if (!st.module) fail(`mã giọng đọc mới không có trong app: ${JSON.stringify(st)}`);
    const t0 = Date.now();
    const r = st.installed ? { ok: true } : await ev(`return await ${T}.voiceInstall()`, 900000);
    if (!r.ok) return warn(`tải model lỗi (mạng / kho): ${r.error}`);
    const t1 = Date.now();
    await ev(`await ${T}.voicePreview('khanh_vy');return 1`, 300000);
    if (!alive()) fail('app tắt khi đọc bằng giọng mới');
    return `${st.installed ? 'model có sẵn' : `tải model ${((t1 - t0) / 1000).toFixed(0)} giây`}, đọc thử ${((Date.now() - t1) / 1000).toFixed(1)} giây`;
  });

  await step('Quảng cáo tặng thưởng (test)', async () => {
    if ((await ev(`return ${T}.settings().tier`)) !== 'free') return 'gói Pro (bản APK thử): không có quảng cáo, bỏ qua';
    await ev(`${T}.goTab({name:'stones'});return 1`);
    await sleep(1500);
    if (!(await clickText('/Xem quảng cáo/'))) return warn('không thấy nút xem quảng cáo');
    await sleep(15000);
    const act = adb('shell', 'dumpsys', 'activity', 'activities');
    const shown = /AdActivity/.test(act.split('\n').filter((l) => /topResumedActivity|mResumedActivity/.test(l)).join(' '));
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await sleep(2000);
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await sleep(2000);
    if (!alive()) adb('shell', 'am', 'start', '-n', `${PKG}/.MainActivity`);
    await connect();
    return shown ? 'quảng cáo đã hiện' : warn('không thấy quảng cáo (máy ảo không có quảng cáo test)');
  }, { soft: true });

  await step('Cài đặt: nghe thử giọng đọc', async () => {
    await ev(`${T}.goTab({name:'settings'});return 1`);
    await sleep(1500);
    if (!(await clickText('/^Nghe thử$/'))) return warn('không thấy nút Nghe thử');
    await sleep(4000);
  }, { soft: true });

  await step('Kim cương lưu dạng mã hoá (không có số dạng chữ trong Preferences)', async () => {
    await ev(`${T}.patchSettings({stones:42});return 1`);
    await sleep(1500);
    const r = await ev(`const v=await ${T}.prefs('gb.settings.v1');const o=JSON.parse(v||'{}');return JSON.stringify({w:typeof o.w,stones:o.stones})`);
    const o = JSON.parse(r || '{}');
    if (o.w !== 'string' || o.stones !== undefined) fail(`Preferences: ${r}`);
  });

  await step('Mở lại app sau khi dùng', async () => {
    adb('shell', 'am', 'force-stop', PKG);
    adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
    if (!(await connect())) fail('không kết nối lại được');
    if (!(await waitFor(`return ${T}?.route().name==='hub'`, 30000))) fail('mở app không vào màn chọn chế độ');
    const n = await waitFor(`return ${T}?.stories().length`, 30000);
    if (!n) fail('thư viện trống sau khi mở lại');
    const st = await ev(`return ${T}.settings().stones`);
    await ev(`${T}.patchSettings({stones:0});return 1`);
    if (st !== 42) fail(`kim cương sau khi mở lại = ${st} (mong đợi 42: giải mã ví lỗi)`);
    return `${n} truyện trong thư viện, kim cương giữ nguyên`;
  });
}

const t0 = Date.now();
try {
  await main();
} catch (e) {
  steps.push({ name: 'flow_check', s: 'fail', d: String(e.message || e) });
}
ws?.close();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ seconds: Math.round((Date.now() - t0) / 1000), steps, jsErrors }, null, 2));
log(`flow_check: ${steps.filter((s) => s.s === 'ok').length} ok, ${steps.filter((s) => s.s === 'warn').length} warn, ${steps.filter((s) => s.s === 'fail').length} fail`);
process.exit(0);
