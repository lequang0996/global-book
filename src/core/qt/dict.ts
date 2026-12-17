/**
 * Kho từ điển Quick Translate trên máy.
 *
 * VietPhrase (~800 nghìn dòng, 31 MB) quá lớn để nạp hết vào RAM điện thoại, nên khi tải về lần đầu
 * mỗi bảng (name / pronoun / vp) được chia theo KÝ TỰ ĐẦU của khoá và lưu thành từng "xô" trong IndexedDB.
 * Khi convert một chương chỉ đọc các xô của những chữ Hán xuất hiện trong chương đó.
 * PhienAm (17 nghìn chữ) và Rule (vài trăm dòng) nhỏ nên nạp nguyên.
 * Sửa từ điển của người dùng lưu ở bảng overlay (chỉ trên máy), ưu tiên cao hơn từ điển gốc.
 */
import { blobGet, db, listOverlay, putOverlay, listNames, type StoryName } from '../db';
import { unsealText } from '../vault';

export type Table = 'name' | 'pronoun' | 'vp' | 'phienam';
export const TABLES: Table[] = ['name', 'pronoun', 'vp'];

export const LEX_CHARS = '㐀-䶿一-鿿豈-﫿぀-ヿㇰ-ㇿ';
const LEX_KEY_RE = new RegExp(`^[${LEX_CHARS}·・]+$`);

export function splitEntry(line: string): [string, string] | null {
  if (!line || line.startsWith('#')) return null;
  let l = line;
  if (!l.includes('=')) {
    if (!l.includes('\t')) return null;
    l = l.replace('\t', '=');
  }
  const p = l.indexOf('=');
  const k = l.slice(0, p).trim();
  if (!k) return null;
  return [k, l.slice(p + 1).trim()];
}

export function firstMeaning(v: string): string {
  const i = v.indexOf('|');
  // dấu ghi chú "(*)" của từ điển Names ("金手指=kim thủ chỉ (*)") không phải chữ để đọc
  return (i < 0 ? v : v.slice(0, i)).replace(/\s*\(\*\)/g, '').trim();
}

/** Chia nội dung một file từ điển thành các xô theo ký tự đầu (dùng trong worker khi tải lần đầu). */
export function bucketize(text: string, lexOnly = true): Map<string, string[]> {
  const buckets = new Map<string, string[]>();
  let start = 0;
  const n = text.length;
  while (start < n) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = n;
    let line = text.slice(start, end);
    start = end + 1;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    const kv = splitEntry(line);
    if (!kv) continue;
    if (lexOnly && !LEX_KEY_RE.test(kv[0])) continue;
    const first = String.fromCodePoint(kv[0].codePointAt(0)!);
    let b = buckets.get(first);
    if (!b) buckets.set(first, (b = []));
    b.push(`${kv[0]}=${kv[1]}`);
  }
  return buckets;
}

function parseBucket(data: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of data.split('\n')) {
    const p = line.indexOf('=');
    if (p > 0) m.set(line.slice(0, p), line.slice(p + 1)); // dòng sau ghi đè dòng trước (giống SQLite lấy dòng cuối)
  }
  return m;
}

class LRU<V> {
  private m = new Map<string, V>();
  constructor(private max: number) {}
  get(k: string): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) {
      this.m.delete(k);
      this.m.set(k, v);
    }
    return v;
  }
  set(k: string, v: V) {
    this.m.delete(k);
    this.m.set(k, v);
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
  clear() {
    this.m.clear();
  }
}

export class DictStore {
  private cache = new LRU<Map<string, string>>(6000);
  private phienam: Map<string, string> | null = null;
  private rules: string[] | null = null;
  private overlay: Map<string, Map<string, string | null>> | null = null;
  version = 0;

  async ready(): Promise<boolean> {
    const meta = await blobGet('dict:meta');
    return !!meta;
  }

  invalidate() {
    this.cache.clear();
    this.phienam = null;
    this.rules = null;
    this.overlay = null;
    this.version++;
  }

  async loadOverlay(): Promise<Map<string, Map<string, string | null>>> {
    if (this.overlay) return this.overlay;
    const m = new Map<string, Map<string, string | null>>();
    for (const t of ['name', 'pronoun', 'vp', 'phienam']) m.set(t, new Map());
    for (const o of await listOverlay()) m.get(o.table)?.set(o.key, o.value);
    this.overlay = m;
    return m;
  }

  async phienAm(): Promise<Map<string, string>> {
    if (this.phienam) return this.phienam;
    const b = await blobGet('dict:phienam');
    const m = new Map<string, string>();
    const text = b ? await unsealText(b.data) : '';
    if (text) {
      for (const line of text.split('\n')) {
        const kv = splitEntry(line.replace(/\r$/, ''));
        if (kv) m.set(kv[0], kv[1]);
      }
    }
    this.phienam = m;
    return m;
  }

  async ruleLines(): Promise<string[]> {
    if (this.rules) return this.rules;
    const b = await blobGet('dict:rule');
    const text = b ? await unsealText(b.data) : '';
    this.rules = text ? text.split(/\r?\n/) : [];
    return this.rules;
  }

  /** Nạp các xô cần thiết của một bảng. */
  async buckets(table: Exclude<Table, 'phienam'>, firsts: Iterable<string>): Promise<Map<string, Map<string, string>>> {
    const out = new Map<string, Map<string, string>>();
    const missing: string[] = [];
    for (const f of firsts) {
      const c = this.cache.get(`${table}:${f}`);
      if (c) out.set(f, c);
      else missing.push(f);
    }
    if (missing.length) {
      const d = await db();
      const tx = d.transaction('dict', 'readonly');
      const rows = await Promise.all(missing.map((f) => tx.store.get(`${table}:${f}`)));
      await tx.done;
      const texts = await Promise.all(rows.map((r) => (r ? unsealText(r.data) : '')));
      missing.forEach((f, i) => {
        const m = texts[i] ? parseBucket(texts[i]) : new Map<string, string>();
        this.cache.set(`${table}:${f}`, m);
        out.set(f, m);
      });
    }
    return out;
  }

  /** Tra một khoá (dùng cho bảng sửa từ). */
  async get(table: Table, key: string): Promise<string | null> {
    const ov = (await this.loadOverlay()).get(table)!;
    if (ov.has(key)) return ov.get(key) ?? null;
    if (table === 'phienam') return (await this.phienAm()).get(key) ?? null;
    const f = String.fromCodePoint(key.codePointAt(0)!);
    const b = (await this.buckets(table, [f])).get(f)!;
    return b.get(key) ?? null;
  }

  async setUser(table: Table, key: string, value: string | null) {
    await putOverlay(table, key, value);
    if (this.overlay) this.overlay.get(table)!.set(key, value);
    this.version++;
  }

  async storyNames(storyId: string | undefined): Promise<Map<string, StoryName>> {
    const m = new Map<string, StoryName>();
    if (!storyId) return m;
    for (const n of await listNames(storyId)) m.set(n.han, n);
    return m;
  }
}

export const dictStore = new DictStore();
