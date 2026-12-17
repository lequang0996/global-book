import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export type Lang = 'zh' | 'vi';
export type TextKind = 'src' | 'edit' | `tr:${string}`;

export interface Story {
  id: string;
  name: string; // tên gốc (chữ Hán với truyện Trung)
  viName: string; // tên tiếng Việt (convert)
  lang: Lang;
  kind: 'file' | 'web' | 'epub';
  url: string;
  author: string;
  viAuthor?: string; // tên tác giả đã convert sang tiếng Việt (truyện Trung)
  cover: string; // data URL hoặc http URL
  intro?: string; // mô tả nội dung (nguyên văn)
  viIntro?: string; // mô tả đã convert sang tiếng Việt (truyện Trung)
  createdAt: number;
  updatedAt: number;
  lastChapter: number;
  lastScroll: number;
  chapterCount: number;
  editedCount: number;
  dlUnlocked?: boolean; // gói miễn phí đã trả kim cương để tải truyện này
  reorder?: boolean; // convert: sắp lại trật tự câu cho truyện này (nút trên thanh trình đọc); chưa đặt = theo Cài đặt
  status?: string; // tình trạng trên trang nguồn (连载 / 完结…), truyện online; undefined = chưa đọc
  statusAt?: number; // lúc đọc tình trạng (truyện đang ra đọc lại sau 7 ngày)
}

export interface Chapter {
  storyId: string;
  idx: number;
  number: string; // số chương đã chuẩn hoá (chuỗi số Ả Rập hoặc rỗng)
  title: string; // tiêu đề gốc
  viTitle: string; // tiêu đề tiếng Việt
  url: string;
  hasSource: boolean;
  edited: boolean;
  error: string;
}

export interface StoryName {
  storyId: string;
  han: string;
  vi: string;
  pinyin: string;
  type: string;
  count: number;
}

interface GBSchema extends DBSchema {
  stories: { key: string; value: Story; indexes: { byUpdated: number } };
  chapters: { key: [string, number]; value: Chapter; indexes: { byStory: string } };
  texts: { key: string; value: { key: string; lines: string[]; at: number } };
  dict: { key: string; value: { key: string; data: string | ArrayBuffer } }; // ArrayBuffer = đã mã hoá (vault.ts)
  blobs: { key: string; value: { key: string; data: ArrayBuffer | string; at: number } };
  names: { key: [string, string]; value: StoryName; indexes: { byStory: string } };
  overlay: { key: [string, string]; value: { table: string; key: string; value: string | null } };
  kv: { key: string; value: { key: string; value: unknown } };
}

let dbp: Promise<IDBPDatabase<GBSchema>> | null = null;

export function db(): Promise<IDBPDatabase<GBSchema>> {
  if (!dbp) {
    dbp = openDB<GBSchema>('global-book', 1, {
      upgrade(d) {
        const s = d.createObjectStore('stories', { keyPath: 'id' });
        s.createIndex('byUpdated', 'updatedAt');
        const c = d.createObjectStore('chapters', { keyPath: ['storyId', 'idx'] });
        c.createIndex('byStory', 'storyId');
        d.createObjectStore('texts', { keyPath: 'key' });
        d.createObjectStore('dict', { keyPath: 'key' });
        d.createObjectStore('blobs', { keyPath: 'key' });
        const n = d.createObjectStore('names', { keyPath: ['storyId', 'han'] });
        n.createIndex('byStory', 'storyId');
        d.createObjectStore('overlay', { keyPath: ['table', 'key'] });
        d.createObjectStore('kv', { keyPath: 'key' });
      },
    });
  }
  return dbp;
}

export const textKey = (storyId: string, idx: number, kind: TextKind) => `${storyId}|${idx}|${kind}`;

// ---------------------------------------------------------------- truyện
export async function listStories(): Promise<Story[]> {
  const all = await (await db()).getAll('stories');
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}
export async function getStory(id: string) {
  return (await db()).get('stories', id);
}
export async function putStory(s: Story) {
  await (await db()).put('stories', s);
}
export async function deleteStory(id: string) {
  const d = await db();
  const chs = await d.getAllFromIndex('chapters', 'byStory', id);
  const tx = d.transaction(['stories', 'chapters', 'texts', 'names', 'kv'], 'readwrite');
  await tx.objectStore('stories').delete(id);
  for (const pre of ['ner:', 'ner3:']) await tx.objectStore('kv').delete(IDBKeyRange.bound(`${pre}${id}:`, `${pre}${id}:￿`)); // kết quả NER từng chương
  for (const c of chs) {
    await tx.objectStore('chapters').delete([id, c.idx]);
  }
  let cur = await tx.objectStore('texts').openCursor(IDBKeyRange.bound(`${id}|`, `${id}|￿`));
  while (cur) {
    await cur.delete();
    cur = await cur.continue();
  }
  let nc = await tx.objectStore('names').index('byStory').openCursor(id);
  while (nc) {
    await nc.delete();
    nc = await nc.continue();
  }
  await tx.done;
}

// ---------------------------------------------------------------- chương
export async function listChapters(storyId: string): Promise<Chapter[]> {
  const all = await (await db()).getAllFromIndex('chapters', 'byStory', storyId);
  all.sort((a, b) => a.idx - b.idx);
  await fixExtraNumbers(all);
  return all;
}

/**
 * Sửa dữ liệu cũ: chương không có số (lời cảm tạ, thông báo…) từng được gán số theo vị trí (idx + 1)
 * nên trùng số với chương thật -> bản biên tập trên Drive bị lấy nhầm. Bỏ số của chương phụ
 * và xoá bản biên tập của cả nhóm trùng để lấy/biên tập lại cho đúng.
 */
async function fixExtraNumbers(all: Chapter[]) {
  const groups = new Map<string, Chapter[]>();
  for (const c of all) if (c.number) groups.set(c.number, [...(groups.get(c.number) || []), c]);
  const changed: Chapter[] = [];
  let cleared = 0;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const extra = g.filter((c) => c.number === String(c.idx + 1));
    if (!extra.length || extra.length === g.length) continue;
    for (const c of extra) c.number = '';
    for (const c of g) {
      if (c.edited) {
        await deleteText(c.storyId, c.idx, 'edit');
        cleared++;
      }
      c.edited = false;
      changed.push(c);
    }
  }
  if (!changed.length) return;
  await putChapters(changed);
  const st = cleared ? await getStory(changed[0].storyId) : undefined;
  if (st) await putStory({ ...st, editedCount: Math.max(0, (st.editedCount || 0) - cleared) });
}
export async function getChapter(storyId: string, idx: number) {
  return (await db()).get('chapters', [storyId, idx]);
}
export async function putChapters(chs: Chapter[]) {
  const d = await db();
  const tx = d.transaction('chapters', 'readwrite');
  for (const c of chs) await tx.store.put(c);
  await tx.done;
}

// ---------------------------------------------------------------- nội dung
export async function getText(storyId: string, idx: number, kind: TextKind): Promise<string[] | null> {
  const r = await (await db()).get('texts', textKey(storyId, idx, kind));
  return r ? r.lines : null;
}
export async function putText(storyId: string, idx: number, kind: TextKind, lines: string[]) {
  await (await db()).put('texts', { key: textKey(storyId, idx, kind), lines, at: Date.now() });
}
/** Các chương đã có văn bản loại kind (vd. bản dịch `tr:en`) của truyện -> dòng đầu (tiêu đề chương đã dịch). */
export async function textHeads(storyId: string, kind: TextKind): Promise<Map<number, string>> {
  const d = await db();
  const out = new Map<number, string>();
  const keys = await d.getAllKeys('texts', IDBKeyRange.bound(`${storyId}|`, `${storyId}|\uffff`));
  for (const k of keys) {
    const parts = String(k).split('|');
    if (parts.length !== 3 || parts[2] !== kind) continue;
    const r = await d.get('texts', k);
    if (r?.lines?.length) out.set(Number(parts[1]), String(r.lines[0] || ''));
  }
  return out;
}
/** Số chương đã có văn bản loại kind (chỉ đọc khoá, nhanh): tiến độ "Dịch cả truyện". */
export async function textCount(storyId: string, kind: TextKind): Promise<number> {
  const keys = await (await db()).getAllKeys('texts', IDBKeyRange.bound(`${storyId}|`, `${storyId}|\uffff`));
  const tail = `|${kind}`;
  return keys.filter((k) => String(k).endsWith(tail)).length;
}
export async function deleteText(storyId: string, idx: number, kind: TextKind) {
  await (await db()).delete('texts', textKey(storyId, idx, kind));
}

// ---------------------------------------------------------------- kv
export async function kvGet<T>(key: string, def: T): Promise<T> {
  const r = await (await db()).get('kv', key);
  return r ? (r.value as T) : def;
}
export async function kvSet(key: string, value: unknown) {
  await (await db()).put('kv', { key, value });
}

// ---------------------------------------------------------------- blob (model, cấu hình)
export async function blobGet(key: string) {
  return (await db()).get('blobs', key);
}
export async function blobSet(key: string, data: ArrayBuffer | string) {
  await (await db()).put('blobs', { key, data, at: Date.now() });
}

// ---------------------------------------------------------------- tên riêng từng truyện (NER)
export async function listNames(storyId: string): Promise<StoryName[]> {
  return (await db()).getAllFromIndex('names', 'byStory', storyId);
}
export async function putNames(list: StoryName[]) {
  const d = await db();
  const tx = d.transaction('names', 'readwrite');
  for (const n of list) await tx.store.put(n);
  await tx.done;
}
export async function deleteName(storyId: string, han: string) {
  await (await db()).delete('names', [storyId, han]);
}
/** Xoá nhiều tên khỏi từ điển riêng của truyện (khoá không có thì bỏ qua). */
export async function deleteNames(storyId: string, hans: string[]) {
  const tx = (await db()).transaction('names', 'readwrite');
  for (const h of new Set(hans)) await tx.store.delete([storyId, h]);
  await tx.done;
}

// ---------------------------------------------------------------- chỉnh sửa từ điển chung (chỉ trên máy)
export async function listOverlay() {
  return (await db()).getAll('overlay');
}
export async function putOverlay(table: string, key: string, value: string | null) {
  await (await db()).put('overlay', { table, key, value });
}
