/**
 * Dựng src/assets/idioms.json: danh sách thành ngữ (giản thể) từ chinese-xinhua data/idiom.json (MIT, pwxcoo; xem
 * src/assets/idioms-LICENSE.txt) + nghĩa thuần Việt (scripts/idioms/meanings.txt).
 *   node scripts/idioms/build.mjs <đường dẫn idiom.json của chinese-xinhua>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { Converter } from 'opencc-js';
const t2s = Converter({ from: 't', to: 'cn' });
const src = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const words = [...new Set(src.map((x) => t2s(String(x.word).trim())).filter((w) => /^[\u4e00-\u9fff]{4,12}$/.test(w)))].sort();
const m = {};
for (const l of readFileSync(new URL('./meanings.txt', import.meta.url), 'utf8').split('\n')) {
  const s = l.trim();
  if (!s || s.startsWith('#')) continue;
  const i = s.indexOf('=');
  if (i > 0) m[t2s(s.slice(0, i).trim())] = s.slice(i + 1).trim();
}
writeFileSync(new URL('../../src/assets/idioms.json', import.meta.url), JSON.stringify({ w: words.join('|'), m }));
console.log(words.length, 'thành ngữ,', Object.keys(m).length, 'nghĩa');
