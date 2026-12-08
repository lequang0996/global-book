// Tạo icon launcher (thường + adaptive + monochrome), splash và ảnh store từ logo SVG tự vẽ.
import sharp from 'sharp';
import { mkdirSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const RES = 'android/app/src/main/res';
const GOLD = `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F6DFA4"/><stop offset=".55" stop-color="#E2B866"/><stop offset="1" stop-color="#C98F3E"/></linearGradient>`;
const BG = `<linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1C3260"/><stop offset="1" stop-color="#0A1428"/></linearGradient>`;
const mark = (fill = 'url(#g)', stroke = 'url(#g)', cut = '#1C3260') => `
  <circle cx="32" cy="25" r="11" fill="none" stroke="${stroke}" stroke-width="2.4"/>
  <path d="M21 25h22M32 14c3.4 3.2 4.8 7 4.8 11s-1.4 7.8-4.8 11c-3.4-3.2-4.8-7-4.8-11s1.4-7.8 4.8-11Z" fill="none" stroke="${stroke}" stroke-width="2"/>
  <path d="M32 44c-5-3.4-11.5-4.4-19-3.6V50c7.5-.8 14 .2 19 3.6 5-3.4 11.5-4.4 19-3.6v-9.6c-7.5-.8-14 .2-19 3.6Z" fill="${fill}"/>
  ${cut ? `<path d="M32 44v9.6" stroke="${cut}" stroke-width="1.4"/>` : ''}`;

const full = (rx = 14) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs>${BG}${GOLD}</defs><rect width="64" height="64" rx="${rx}" fill="url(#b)"/><g transform="translate(32 33) scale(.92) translate(-32 -33)">${mark()}</g></svg>`;
const round = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs>${BG}${GOLD}</defs><circle cx="32" cy="32" r="32" fill="url(#b)"/><g transform="translate(32 33) scale(.82) translate(-32 -33)">${mark()}</g></svg>`;
// adaptive foreground 108dp: nội dung nằm trong vùng an toàn 66dp ở giữa
const fg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><defs>${GOLD}</defs><g transform="translate(54 55) scale(1.05) translate(-32 -33)">${mark('url(#g)', 'url(#g)', '#13254A')}</g></svg>`;
const mono = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><g transform="translate(54 55) scale(1.05) translate(-32 -33)">${mark('#fff', '#fff', '')}</g></svg>`;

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
    <color name="ic_launcher_background">#13254A</color>
</resources>
`);

// Splash (legacy, Android < 12): nền tím đậm + logo ở giữa
const splash = (w, h) => {
  const s = Math.min(w, h) * 0.32;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs>${GOLD}<radialGradient id="r" cx=".5" cy=".45" r=".7"><stop offset="0" stop-color="#1C3260"/><stop offset="1" stop-color="#0C1830"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#r)"/><g transform="translate(${w / 2 - s / 2} ${h / 2 - s / 2}) scale(${s / 64})">${mark('url(#g)', 'url(#g)', '#0C1830')}</g></svg>`;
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
<defs>${GOLD}<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1C3260"/><stop offset=".6" stop-color="#0F1E3D"/><stop offset="1" stop-color="#1A3A66"/></linearGradient>
<radialGradient id="glow" cx=".22" cy=".5" r=".4"><stop offset="0" stop-color="#E2B866" stop-opacity=".35"/><stop offset="1" stop-color="#E2B866" stop-opacity="0"/></radialGradient></defs>
<rect width="1024" height="500" fill="url(#bg)"/><rect width="1024" height="500" fill="url(#glow)"/>
<g opacity=".12" stroke="#F6DFA4" fill="none"><circle cx="880" cy="90" r="120"/><circle cx="880" cy="90" r="170"/><circle cx="960" cy="470" r="90"/></g>
<g transform="translate(110 110) scale(4.4)">${mark('url(#g)', 'url(#g)', '#0F1E3D')}</g>
<text x="440" y="230" font-family="Georgia, 'Times New Roman', serif" font-size="74" font-weight="700" fill="url(#g)">Global Book</text>
<text x="444" y="290" font-family="Segoe UI, Arial, sans-serif" font-size="34" fill="#EDE7FF" letter-spacing="2">Read All In One</text>
<text x="444" y="350" font-family="Segoe UI, Arial, sans-serif" font-size="24" fill="#C9BEF2">EPUB · TXT · Online · TTS · AI</text>
</svg>`;
writeFileSync('store/feature-graphic-1024x500.png', await sharp(Buffer.from(feature)).png().toBuffer());
console.log('icons ok');
