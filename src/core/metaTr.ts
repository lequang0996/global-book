/**
 * Dịch phần hiển thị (tên truyện, tác giả, giới thiệu, tên chương, thể loại… ở thư viện, trang truyện, mục lục, Đọc online)
 * sang ngôn ngữ đọc khi khác tiếng Việt. Gemini (TRANSLATE_MODELS) dịch theo lô, ưu tiên từ chữ Hán gốc; kết quả lưu trên máy
 * (kv `mtr:<mã>`), giao diện tự cập nhật khi có bản dịch. Chưa có API key / chưa dịch xong thì hiện bản tiếng Việt.
 */
import { signal } from '@preact/signals';
import { generate, TRANSLATE_MODELS } from './gemini';
import { kvGet, kvSet } from './db';
import { settings, translating, readingLang } from './settings';
import { langInfo } from './langs';

const cache = signal<Record<string, string>>({});
let loadedLang = '';
let loading: Promise<void> | null = null;
const pending = new Set<string>();
const failed = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
const BATCH = 40;

const hasKey = () => settings.value.geminiKeys.some((k) => k.trim());

async function ensureLoaded(lang: string) {
  if (loadedLang === lang) return;
  if (!loading)
    loading = (async () => {
      cache.value = await kvGet<Record<string, string>>(`mtr:${lang}`, {});
      loadedLang = lang;
      pending.clear();
      failed.clear();
    })().finally(() => (loading = null));
  await loading;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function save(lang: string) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void kvSet(`mtr:${lang}`, cache.value), 1500);
}

function prompt(lang: string): string {
  const info = langInfo(lang);
  return `You translate short texts shown in a web-novel reading app (novel titles, author pen names, synopses, chapter titles, genre and menu labels) into ${info.name} (${info.native}).
Input: a JSON array of strings (Chinese, or Vietnamese machine translations of Chinese). Output: a JSON array of the SAME length and order with each string translated into natural ${info.name}.
- Keep line breaks inside a string. No notes, no numbering.
- Character and place names${info.pinyin ? ': Hanyu Pinyin without tone marks' : ': the usual form in ' + info.name}. Author pen names: translate their meaning only if they are clearly words, otherwise Pinyin.
- Do not leave any string in Chinese or Vietnamese.`;
}

/** Dịch một lô; trả về false nếu nên dừng (hết quota / quá tải: thử lại sau). Lô lỗi khác thì chia đôi dịch tiếp. */
async function translateBatch(lang: string, batch: string[]): Promise<boolean> {
  try {
    const out = await generate(prompt(lang), JSON.stringify(batch), {
      json: true,
      models: TRANSLATE_MODELS,
      validate: (o) => {
        try {
          const a = JSON.parse(o);
          return Array.isArray(a) && a.length === batch.length ? null : 'Length mismatch';
        } catch {
          return 'Bad JSON';
        }
      },
    });
    const arr = JSON.parse(out) as unknown[];
    if (readingLang() !== lang) return true; // đã đổi ngôn ngữ giữa chừng
    const next = { ...cache.value };
    batch.forEach((s, i) => {
      const v = String(arr[i] ?? '').trim();
      if (v) next[s] = v;
    });
    cache.value = next;
    save(lang);
    return true;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'busy' || code === 'quota') {
      // Gemini quá tải / hết lượt: để lại hàng chờ, thử lại sau 30 giây
      batch.forEach((s) => pending.add(s));
      setTimeout(() => void run(), 30_000);
      return false;
    }
    if (code === 'nokey' || code === 'key' || code === 'cancel') return false;
    if (batch.length > 1) {
      // lô lỗi (lệch số dòng…): chia đôi để phần còn lại vẫn dịch được
      const h = Math.ceil(batch.length / 2);
      return (await translateBatch(lang, batch.slice(0, h))) && translateBatch(lang, batch.slice(h));
    }
    failed.add(batch[0]); // lần mở app sau thử lại
    return true;
  }
}

async function run() {
  if (running) return;
  running = true;
  try {
    while (pending.size) {
      const lang = readingLang();
      if (!translating() || !hasKey()) return pending.clear();
      await ensureLoaded(lang);
      const batch = [...pending].filter((s) => !(s in cache.value)).slice(0, BATCH);
      // bỏ khỏi hàng chờ cả chữ đã có bản dịch để vòng lặp luôn kết thúc
      for (const s of [...pending]) if (s in cache.value || batch.includes(s)) pending.delete(s);
      if (!batch.length) continue;
      if (!(await translateBatch(lang, batch))) return;
    }
  } finally {
    running = false;
  }
}

function request(src: string) {
  if (pending.has(src) || failed.has(src)) return;
  pending.add(src);
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void run(), 400); // gom các chữ của cùng một màn hình thành một lô
}

/**
 * Chữ hiển thị theo ngôn ngữ đọc: src = bản gốc để dịch (ưu tiên chữ Hán), vi = bản đang hiện (tiếng Việt).
 * Đọc tiếng Việt, chưa có key hoặc chưa dịch xong -> trả vi (và xếp src vào hàng dịch).
 */
export function tx(src: string | undefined | null, vi?: string | null): string {
  const shown = vi || src || '';
  const s = (src || '').trim();
  if (!s || !translating() || !hasKey()) return shown;
  const lang = readingLang();
  const c = cache.value; // theo dõi tín hiệu: có bản dịch thì giao diện vẽ lại
  if (loadedLang !== lang) {
    void ensureLoaded(lang).then(() => request(s));
    return shown;
  }
  const hit = c[s];
  if (hit) return hit;
  request(s);
  return shown;
}

const VI_MARK = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
const zhMemo = new Map<string, string[]>();

/**
 * Từ khoá tìm kiếm viết bằng ngôn ngữ đọc (tiếng Anh…) -> chữ Hán để tìm trên trang Trung.
 * Trước hết dò ngược bản dịch đã lưu (tên truyện đã thấy), rồi hỏi Gemini (TRANSLATE_MODELS).
 * Trả [] nếu đang đọc tiếng Việt, từ khoá có dấu tiếng Việt / chữ Hán, hoặc chưa có key (dùng cách dịch ngược QT).
 */
export async function zhFromForeign(query: string): Promise<string[]> {
  const q = query.trim();
  if (!q || !translating() || !hasKey() || VI_MARK.test(q) || /[㐀-鿿]/.test(q)) return [];
  const lang = readingLang();
  const key = `${lang}|${q.toLowerCase()}`;
  const hit = zhMemo.get(key);
  if (hit) return hit;
  await ensureLoaded(lang);
  const lower = q.toLowerCase();
  // tên đã dịch trùng khớp / chứa từ khoá: dùng luôn chữ Hán gốc
  const known = Object.entries(cache.value)
    .filter(([zh, v]) => /[㐀-鿿]/.test(zh) && zh.length <= 30 && v.toLowerCase().includes(lower))
    .sort((a, b) => +(b[1].toLowerCase() !== lower) - +(a[1].toLowerCase() !== lower) || a[0].length - b[0].length)
    .map(([zh]) => zh)
    .slice(0, 2);
  let guess: string[] = [];
  try {
    const info = langInfo(lang);
    const out = await generate(
      `The user searches a Chinese web-novel site with a query written in ${info.name}. Give the Chinese search terms most likely to find it: the original Chinese title if the query is a translated novel title (Traditional Chinese first, then Simplified if different), otherwise short Chinese keywords. Character names in Pinyin -> Chinese characters. Output a JSON array of at most 3 strings, best first.`,
      q,
      {
        json: true,
        models: TRANSLATE_MODELS,
        validate: (o) => {
          try {
            const a = JSON.parse(o);
            return Array.isArray(a) && a.length ? null : 'Bad list';
          } catch {
            return 'Bad JSON';
          }
        },
      },
    );
    guess = (JSON.parse(out) as unknown[]).map((x) => String(x).trim()).filter((x) => /[㐀-鿿]/.test(x));
  } catch {
    /* không gọi được Gemini: chỉ dùng tên đã biết */
  }
  const res = [...new Set([...known, ...guess])].slice(0, 4);
  if (res.length) zhMemo.set(key, res);
  return res;
}
