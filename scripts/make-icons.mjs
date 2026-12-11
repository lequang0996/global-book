// Tạo icon launcher (thường + adaptive + monochrome), splash và ảnh store từ logo SVG tự vẽ.
import sharp from 'sharp';
import { mkdirSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { logoSvgInner, logoSvg } from '../src/assets/logo-mark.js';

const RES = 'android/app/src/main/res';
const BG_COLOR = '#1B3768';
const inner = (o) => logoSvgInner('i', o);
const full = (rx = 28) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">${inner({ rx })}</svg>`;
const round = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">${inner({ bg: 'round' })}</svg>`;
// adaptive foreground 108dp: nội dung nằm trong vùng an toàn 66dp ở giữa (logo 128 -> 72 đơn vị)
const fg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><g transform="translate(18 18) scale(.5625)">${inner({ bg: 'none' })}</g></svg>`;
const mono = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><g transform="translate(18 18) scale(.5625)">${inner({ mono: true })}</g></svg>`;
const mark = (o = {}) => inner({ bg: 'none', ...o });

const png = (svg, w, h = w) => sharp(Buffer.from(svg), { density: 600 }).resize(w, h).png({ compressionLevel: 9 }).toBuffer();
const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

for (const [d, k] of Object.entries(dens)) {
  const dir = join(RES, `mipmap-${d}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ic_launcher.png'), await png(full(), 48 * k));
  writeFileSync(join(dir, 'ic_launcher_round.png'), await png(round, 48 * k));
  writeFileSync(join(dir, 'ic_launcher_foreground.png'), await png(fg, 108 * k));
  writeFileSync(join(dir, 'ic_launcher_monochrome.png'), await png(mono, 108 * k));
}
const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>
</adaptive-icon>
`;
writeFileSync(join(RES, 'mipmap-anydpi-v26/ic_launcher.xml'), adaptive);
writeFileSync(join(RES, 'mipmap-anydpi-v26/ic_launcher_round.xml'), adaptive);
writeFileSync(join(RES, 'values/ic_launcher_background.xml'), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">${BG_COLOR}</color>
</resources>
`);

// Splash (legacy, Android < 12): nền xanh đậm + logo ở giữa
const splash = (w, h) => {
  const s = Math.min(w, h) * 0.42;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><radialGradient id="r" cx=".5" cy=".45" r=".7"><stop offset="0" stop-color="#2B4F8C"/><stop offset="1" stop-color="#0F2147"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#r)"/><g transform="translate(${w / 2 - s / 2} ${h / 2 - s / 2}) scale(${s / 128})">${mark()}</g></svg>`;
};
for (const dir of readdirSync(RES).filter((d) => d.startsWith('drawable'))) {
  const f = join(RES, dir, 'splash.png');
  if (!existsSync(f)) continue;
  const m = await sharp(f).metadata();
  writeFileSync(f, await sharp(Buffer.from(splash(m.width, m.height))).png({ compressionLevel: 9 }).toBuffer());
}

// Ảnh store
mkdirSync('store', { recursive: true });
writeFileSync('store/icon-512.png', await png(full(0), 512));
const feature = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="500" viewBox="0 0 1024 500">
<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2B4F8C"/><stop offset=".6" stop-color="#1B3768"/><stop offset="1" stop-color="#0F2147"/></linearGradient>
<radialGradient id="glow" cx=".23" cy=".5" r=".42"><stop offset="0" stop-color="#FFD978" stop-opacity=".22"/><stop offset="1" stop-color="#FFD978" stop-opacity="0"/></radialGradient></defs>
<rect width="1024" height="500" fill="url(#bg)"/><rect width="1024" height="500" fill="url(#glow)"/>
<g opacity=".12" stroke="#FFD978" fill="none" stroke-width="2"><circle cx="900" cy="80" r="130"/><circle cx="900" cy="80" r="190"/><circle cx="980" cy="480" r="100"/></g>
<g transform="translate(60 60) scale(2.95)">${mark()}</g>
<text x="460" y="225" font-family="Georgia, 'Times New Roman', serif" font-size="76" font-weight="700" fill="#FFFFFF">Global Book</text>
<text x="464" y="285" font-family="Segoe UI, Arial, sans-serif" font-size="34" fill="#FFD978" letter-spacing="2">Read All In One</text>
<text x="464" y="345" font-family="Segoe UI, Arial, sans-serif" font-size="24" fill="#C9D6EC">EPUB · TXT · Online · TTS · AI</text>
</svg>`;
writeFileSync('store/feature-graphic-1024x500.png', await sharp(Buffer.from(feature)).png().toBuffer());
writeFileSync('public/favicon.svg', logoSvg('f') + '\n'); // favicon bản web
console.log('icons ok');
