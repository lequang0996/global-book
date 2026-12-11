// Chụp ảnh màn hình store: chỉ điện thoại, giao diện sáng, tiếng Việt + tiếng Anh, 8 màn hình -> store/phone/<lang>-<n>-<tên>.png
// Cần: dev server đang chạy (npm run dev, http://localhost:5173), Chrome hoặc Edge đã cài. Dùng: npm run screenshots
import { chromium } from 'playwright-core';
import { mkdirSync, readdirSync, rmSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const URL = process.env.GB_URL || 'http://localhost:5173/';
const CHANNEL = process.env.GB_BROWSER || 'chrome';
const DIR = 'store/phone';
mkdirSync(DIR, { recursive: true });
for (const f of readdirSync(DIR)) if (f.endsWith('.png')) rmSync(`${DIR}/${f}`); // bỏ ảnh cũ

const BOOK = {
  vi: {
    name: 'Người Giữ Chữ',
    chapters: [
      ['Chương 1: Tiệm sách bên bờ sông', 'Mưa đầu mùa rơi lất phất trên mái ngói cũ của tiệm sách Thanh Vân. An đẩy cửa bước vào, chuông gió khẽ reo một tiếng trong trẻo.', 'Bà chủ tiệm ngẩng đầu khỏi cuốn sổ, mỉm cười: "Cháu lại đến tìm cuốn truyện hôm trước à?"', 'An gật đầu. Trên kệ gỗ cao nhất, giữa những gáy sách bạc màu, có một cuốn bìa xanh thẫm phát ra ánh sáng mờ nhạt như sao đêm.', 'Cậu đưa tay chạm vào. Trang giấy tự lật mở, từng dòng chữ hiện lên bằng thứ ngôn ngữ cậu chưa từng thấy, rồi chậm rãi chuyển thành tiếng Việt ngay trước mắt.', '"Thì ra cuốn sách này biết đọc lòng người," bà chủ khẽ nói. "Nó chỉ mở ra cho ai thật sự muốn hiểu thế giới."', 'Ngoài kia, dòng sông vẫn chảy, mang theo những chiếc lá đầu tiên của mùa thu.'],
      ['Chương 2: Người giữ chữ', 'Đêm ấy, An không ngủ được. Cuốn sách nằm trên bàn, ánh sáng xanh lan dần khắp căn phòng nhỏ.', 'Một giọng nói trầm ấm vang lên từ trang giấy: "Ta là người giữ chữ. Đã lâu lắm rồi mới có người nghe thấy ta."', 'An hít một hơi thật sâu. "Ông muốn gì ở cháu?"', '"Chỉ một điều thôi: hãy đọc hết câu chuyện này, dù nó được viết bằng bao nhiêu thứ tiếng."'],
      ['Chương 3: Thành phố của những trang sách', 'Sáng hôm sau, khi mở mắt, An thấy mình đang đứng giữa một quảng trường lát đá, xung quanh là những tòa nhà xếp chồng như những cuốn sách khổng lồ.', 'Người qua lại nói đủ thứ tiếng, nhưng cậu hiểu tất cả.'],
      ['Chương 4: Thư viện không đáy', 'Cánh cửa thư viện cao đến tận mây, khắc đầy những ký tự cổ xưa.'],
      ['Chương 5: Lời hứa', 'An nắm chặt cuốn sách. Cậu biết hành trình chỉ vừa mới bắt đầu.'],
    ],
  },
  en: {
    name: 'The Keeper of Words',
    chapters: [
      ['Chapter 1: The Bookshop by the River', 'The first rain of the season drifted over the old tiled roof of the Blue Cloud bookshop. An pushed the door open and the wind chime rang once, clear and bright.', 'The owner looked up from her ledger and smiled. "Back for the book you saw the other day?"', 'An nodded. On the highest wooden shelf, between faded spines, a deep blue volume glowed faintly like a night star.', 'He reached out and touched it. The pages turned on their own, lines of a language he had never seen rising up and slowly becoming words he could read.', '"So this book can read hearts," the owner said softly. "It only opens for those who truly want to understand the world."', 'Outside, the river kept flowing, carrying the first leaves of autumn.'],
      ['Chapter 2: The Keeper of Words', 'That night An could not sleep. The book lay on the desk, its blue light spreading across the small room.', 'A warm, deep voice rose from the page: "I am the keeper of words. It has been a long time since anyone could hear me."', 'An took a deep breath. "What do you want from me?"', '"Only one thing: read this story to the end, in however many languages it was written."'],
      ['Chapter 3: The City of Pages', 'The next morning An woke up in a stone square surrounded by buildings stacked like giant books.', 'People spoke every language imaginable, yet he understood them all.'],
      ['Chapter 4: The Bottomless Library', 'The library doors rose into the clouds, carved with ancient symbols.'],
      ['Chapter 5: The Promise', 'An held the book tight. He knew the journey had only just begun.'],
    ],
  },
};

// một hồ sơ trình duyệt dùng lại giữa các lần chạy: từ điển + model chỉ tải một lần (qua dev proxy, chỉ đọc)
const PROFILE = process.env.GB_SHOT_PROFILE || join(tmpdir(), 'gb-store-shots');
const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: CHANNEL,
  viewport: { width: 412, height: 892 },
  deviceScaleFactor: 2.625,
  isMobile: true,
  hasTouch: true,
  colorScheme: 'light',
});
const page = ctx.pages()[0] || (await ctx.newPage());
await page.route('**/generativelanguage.googleapis.com/**', (r) => r.abort()); // không gọi Gemini khi chụp ảnh

async function shoot(lang) {
  await page.goto(URL);
  await page.evaluate((lang) => {
    // tiếng Anh: đọc bản dịch có sẵn (key giả chỉ để mở tab bản dịch; mọi lệnh Gemini bị chặn ở trên)
    const s = { uiLang: lang, readLang: lang, theme: 'light', introSeen: true, launches: 1, stones: 25, geminiKeys: lang === 'en' ? ['AIzaScreenshotOnly'] : [] };
    localStorage.setItem('CapacitorStorage.gb.settings.v1', JSON.stringify(s));
  }, lang);
  await page.reload();
  // đợi tải xong từ điển + model (màn "Đang chuẩn bị dữ liệu" biến mất)
  await page.waitForTimeout(1500);
  await page.waitForFunction(() => !document.querySelector('.res-gate'), null, { timeout: 600000, polling: 2000 });
  await page.waitForTimeout(1000);
  // luôn nhập bản tiếng Việt; tiếng Anh thêm sẵn bản dịch (tr:en) + tên đã dịch, giống người đọc tiếng Anh đọc bản Gemini dịch
  const vi = BOOK.vi;
  const text = vi.chapters.map((c) => c.join('\n')).join('\n\n');
  const sid = await page.evaluate(async ([name, t, en, lang]) => {
    const db = await import('/src/core/db.ts');
    for (const s of await db.listStories()) if (s.name === name || s.name === en.name) await db.deleteStory(s.id); // truyện mẫu của lần chụp trước
    const lib = await import('/src/core/library.ts');
    const st = await lib.importText(name + '.txt', new TextEncoder().encode(t).buffer);
    if (lang === 'en') {
      const chs = await db.listChapters(st.id);
      const names = { [name]: en.name };
      for (const ch of chs) {
        const e = en.chapters[ch.idx];
        if (!e) continue;
        await db.putText(st.id, ch.idx, 'tr:en', e);
        const viHead = t.split('\n\n')[ch.idx].split('\n')[0];
        names[ch.title] = e[0].replace(/^Chapter \d+: /, '');
        names[viHead] = e[0];
        if (ch.viTitle) names[ch.viTitle] = names[ch.title];
      }
      await db.kvSet('mtr:en', names);
    }
    const src = await import('/src/core/web/sources.ts');
    await src.addSource('https://www.sto9.com/').catch(() => {});
    return st.id;
  }, [vi.name, text, BOOK.en, lang]);
  await page.reload(); // nạp lại để giao diện đọc bản dịch / tên đã dịch vừa thêm
  await page.waitForFunction(() => !document.querySelector('.res-gate'), null, { timeout: 600000, polling: 1000 });
  await page.waitForTimeout(1000);
  // chuyển màn hình bằng móc __gbTest của chính app (import module từ ngoài có thể ra bản module khác sau khi dev server nạp lại)
  await page.waitForFunction(() => !!window.__gbTest, null, { timeout: 30000 });
  const nav = async (r) => {
    await page.evaluate(([r, sid]) => {
      const T = window.__gbTest;
      if (r === 'hub') T.goHub();
      else if (['library', 'online', 'settings'].includes(r)) T.goTab({ name: r });
      else if (r === 'story') T.go({ name: 'story', id: sid });
      else if (r === 'reader') T.go({ name: 'reader', id: sid, idx: 0 });
      else T.go({ name: r });
    }, [r, sid]);
    await page.waitForFunction((r) => window.__gbTest.route().name === r, r, { timeout: 10000 });
  };
  let n = 0;
  for (const r of ['hub', 'library', 'story', 'reader', 'online', 'premium', 'stones', 'settings']) {
    await nav(r);
    await page.waitForTimeout(1200);
    await page.screenshot({ path: `${DIR}/${lang}-${++n}-${r}.png` });
  }
}

for (const lang of ['vi', 'en']) await shoot(lang);
await ctx.close();
// kiểm tra: không có hai ảnh giống hệt nhau (chuyển màn hình hỏng thì ảnh trùng)
const seen = new Map();
for (const f of readdirSync(DIR).filter((f) => f.endsWith('.png'))) {
  const h = createHash('md5').update(readFileSync(`${DIR}/${f}`)).digest('hex');
  if (seen.has(h)) throw new Error(`ảnh trùng nhau: ${seen.get(h)} = ${f}`);
  seen.set(h, f);
}
console.log('screenshots ok');
