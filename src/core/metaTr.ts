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
const BATCH = 80;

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

async function run() {
  if (running) return;
  running = true;
  try {
    while (pending.size) {
      const lang = readingLang();
      if (!translating() || !hasKey()) return pending.clear();
      await ensureLoaded(lang);
      // lấy ra khỏi hàng chờ mọi chữ đã xét (kể cả chữ đã có bản dịch) để vòng lặp luôn kết thúc
      const take = [...pending].slice(0, BATCH * 2);
      take.forEach((s) => pending.delete(s));
      const batch = take.filter((s) => !(s in cache.value)).slice(0, BATCH);
      take.slice(0, take.length).forEach((s) => !batch.includes(s) && !(s in cache.value) && pending.add(s));
      if (!batch.length) continue;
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
        if (readingLang() !== lang) continue; // đã đổi ngôn ngữ giữa chừng
        const next = { ...cache.value };
        batch.forEach((s, i) => {
          const v = String(arr[i] ?? '').trim();
          if (v) next[s] = v;
        });
        cache.value = next;
        save(lang);
      } catch (e) {
        // Gemini quá tải: thử lại sau 30 giây; lỗi khác: lần mở app sau thử lại
        if ((e as { code?: string }).code === 'busy') {
          batch.forEach((s) => pending.add(s));
          setTimeout(() => void run(), 30_000);
        } else batch.forEach((s) => failed.add(s));
        return;
      }
    }
  } finally {
    running = false;
  }
}

function request(src: string) {
  if (pending.has(src) || failed.has(src)) return;
  pending.add(src);
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void run(), 400);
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
