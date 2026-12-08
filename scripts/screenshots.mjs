// Chụp ảnh màn hình store (điện thoại + máy tính bảng, sáng/tối) từ bản chạy dev.
// Cần: `npx vite --port 5173` đang chạy, Chrome hoặc Edge đã cài. Dùng: node scripts/screenshots.mjs
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

const URL = process.env.GB_URL || 'http://localhost:5173/';
const CHANNEL = process.env.GB_BROWSER || 'chrome';
mkdirSync('store/phone', { recursive: true });
mkdirSync('store/tablet', { recursive: true });

const chapters = [
  ['Chương 1: Tiệm sách bên bờ sông', 'Mưa đầu mùa rơi lất phất trên mái ngói cũ của tiệm sách Thanh Vân. An đẩy cửa bước vào, chuông gió khẽ reo một tiếng trong trẻo.', 'Bà chủ tiệm ngẩng đầu khỏi cuốn sổ, mỉm cười: "Cháu lại đến tìm cuốn truyện hôm trước à?"', 'An gật đầu. Trên kệ gỗ cao nhất, giữa những gáy sách bạc màu, có một cuốn bìa xanh thẫm phát ra ánh sáng mờ nhạt như sao đêm.', 'Cậu đưa tay chạm vào. Trang giấy tự lật mở, từng dòng chữ hiện lên bằng thứ ngôn ngữ cậu chưa từng thấy, rồi chậm rãi chuyển thành tiếng Việt ngay trước mắt.', '"Thì ra cuốn sách này biết đọc lòng người," bà chủ khẽ nói. "Nó chỉ mở ra cho ai thật sự muốn hiểu thế giới."', 'Ngoài kia, dòng sông vẫn chảy, mang theo những chiếc lá đầu tiên của mùa thu.'],
  ['Chương 2: Người giữ chữ', 'Đêm ấy, An không ngủ được. Cuốn sách nằm trên bàn, ánh sáng xanh lan dần khắp căn phòng nhỏ.', 'Một giọng nói trầm ấm vang lên từ trang giấy: "Ta là người giữ chữ. Đã lâu lắm rồi mới có người nghe thấy ta."', 'An hít một hơi thật sâu. "Ông muốn gì ở cháu?"', '"Chỉ một điều thôi: hãy đọc hết câu chuyện này, dù nó được viết bằng bao nhiêu thứ tiếng."'],
  ['Chương 3: Thành phố của những trang sách', 'Sáng hôm sau, khi mở mắt, An thấy mình đang đứng giữa một quảng trường lát đá, xung quanh là những tòa nhà xếp chồng như những cuốn sách khổng lồ.', 'Người qua lại nói đủ thứ tiếng, nhưng cậu hiểu tất cả.'],
  ['Chương 4: Thư viện không đáy', 'Cánh cửa thư viện cao đến tận mây, khắc đầy những ký tự cổ xưa.'],
  ['Chương 5: Lời hứa', 'An nắm chặt cuốn sách. Cậu biết hành trình chỉ vừa mới bắt đầu.'],
];
const text = chapters.map((c) => c.join('\n')).join('\n\n');

const browser = await chromium.launch({ channel: CHANNEL });

async function shoot(device, theme, lang) {
  const isTab = device === 'tablet';
  const ctx = await browser.newContext({
    viewport: isTab ? { width: 1280, height: 800 } : { width: 412, height: 892 },
    deviceScaleFactor: isTab ? 2 : 2.625,
    isMobile: !isTab,
    hasTouch: true,
    colorScheme: theme,
  });
  const page = await ctx.newPage();
  await page.route('**/__gb**', (r) => r.abort()); // không tải dữ liệu Drive khi chụp ảnh
  await page.addInitScript(([theme, lang]) => {
    const s = { uiLang: lang, theme, introSeen: true, launches: 1, stones: 7 };
    localStorage.setItem('CapacitorStorage.gb.settings.v1', JSON.stringify(s));
  }, [theme, lang]);
  await page.goto(URL);
  await page.waitForTimeout(800);
  const sid = await page.evaluate(async (t) => {
    const lib = await import('/src/core/library.ts');
    const name = document.documentElement.lang === 'en' ? 'The Keeper of Words' : 'Người Giữ Chữ';
    const st = await lib.importText(name + '.txt', new TextEncoder().encode(t).buffer);
    await lib.refreshStories();
    return st.id;
  }, text);
  const kit = (fn) => page.evaluate(async ([fn, sid]) => {
    const k = await import('/src/ui/kit.tsx');
    if (fn === 'lib') k.goTab({ name: 'library' });
    if (fn === 'story') k.go({ name: 'story', id: sid });
    if (fn === 'reader') k.go({ name: 'reader', id: sid, idx: 0 });
    if (fn === 'premium') k.goTab({ name: 'premium' });
    if (fn === 'guide') k.goTab({ name: 'guide' });
    if (fn === 'settings') k.goTab({ name: 'settings' });
  }, [fn, sid]);
  const dir = `store/${device}`;
  const snap = async (n) => { await page.waitForTimeout(600); await page.screenshot({ path: `${dir}/${lang}-${theme}-${n}.png` }); };
  await kit('lib'); await snap('1-library');
  await kit('story'); await snap('2-story');
  await kit('reader'); await snap('3-reader');
  await kit('premium'); await snap('4-premium');
  await kit('guide'); await snap('5-guide');
  await kit('settings'); await snap('6-settings');
  await ctx.close();
}

for (const device of ['phone', 'tablet'])
  for (const lang of ['vi', 'en'])
    for (const theme of ['light', 'dark']) await shoot(device, theme, lang);
await browser.close();
console.log('screenshots ok');
