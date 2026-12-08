/**
 * Sao lưu / khôi phục dữ liệu trên máy (gói Plus, Pro): truyện, chương, nội dung (nguyên văn, biên tập, bản dịch),
 * từ điển riêng của truyện, chỉnh sửa từ điển chung và tiến độ đọc. Không gồm tài nguyên dịch (tải lại từ kho),
 * API key Gemini, gói đăng ký và linh thạch. File .gbk = JSON nén gzip, lưu vào nơi người dùng chọn qua bảng Chia sẻ.
 */
import { db } from './db';
import { settings, patchSettings, type Settings } from './settings';
import { saveFile, stamp } from './files';

const STORES = ['stories', 'chapters', 'texts', 'names', 'overlay', 'kv'] as const;
type StoreName = (typeof STORES)[number];
const SETTING_KEYS: (keyof Settings)[] = [
  'theme', 'readLang', 'fontSize', 'lineHeight', 'fontFamily', 'paper', 'autoEdit', 'geminiModel',
  'ttsRate', 'ttsPitch', 'ttsVoice', 'ttsAutoNext', 'nerMinLen', 'nerMaxLen', 'nerMinFreq', 'nerTypes', 'sleepCustom',
];
const skipKv = (k: string) => /^(ner\d*:|res:)/.test(k);

interface BackupFile {
  app: 'global-book';
  v: 1;
  at: number;
  settings: Partial<Settings>;
  data: Record<StoreName, unknown[]>;
}

async function gzip(text: string): Promise<Uint8Array> {
  const raw = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'undefined') return raw;
  const cs = new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(cs).arrayBuffer());
}
async function gunzip(buf: ArrayBuffer): Promise<string> {
  const b = new Uint8Array(buf);
  if (b[0] === 0x1f && b[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const ds = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(ds).text();
  }
  return new TextDecoder().decode(b);
}

export async function createBackup(dialogTitle: string): Promise<{ stories: number; chapters: number }> {
  const d = await db();
  const data = {} as Record<StoreName, unknown[]>;
  for (const s of STORES) {
    const all = (await d.getAll(s)) as unknown[];
    data[s] = s === 'kv' ? all.filter((r) => !skipKv(String((r as { key: string }).key))) : all;
  }
  const st: Partial<Settings> = {};
  for (const k of SETTING_KEYS) (st as Record<string, unknown>)[k] = settings.value[k];
  const file: BackupFile = { app: 'global-book', v: 1, at: Date.now(), settings: st, data };
  const bytes = await gzip(JSON.stringify(file));
  await saveFile(`GlobalBook_${stamp()}.gbk`, bytes, 'application/octet-stream', dialogTitle);
  return { stories: data.stories.length, chapters: data.chapters.length };
}

/** Khôi phục: gộp vào dữ liệu hiện có (bản ghi trùng khoá được thay bằng bản trong file). */
export async function restoreBackup(buf: ArrayBuffer): Promise<{ stories: number; chapters: number }> {
  let file: BackupFile;
  try {
    file = JSON.parse(await gunzip(buf));
  } catch {
    throw new Error('BAD_BACKUP');
  }
  if (!file || file.app !== 'global-book' || !file.data) throw new Error('BAD_BACKUP');
  const d = await db();
  for (const s of STORES) {
    const rows = file.data[s] || [];
    const tx = d.transaction(s, 'readwrite');
    for (const r of rows) {
      if (s === 'kv' && skipKv(String((r as { key: string }).key))) continue;
      await tx.store.put(r as never);
    }
    await tx.done;
  }
  const st: Partial<Settings> = {};
  for (const k of SETTING_KEYS) if (file.settings && k in file.settings) (st as Record<string, unknown>)[k] = (file.settings as Record<string, unknown>)[k];
  patchSettings(st);
  return { stories: (file.data.stories || []).length, chapters: (file.data.chapters || []).length };
}

/** Bản dịch tiếng Anh đã lưu, theo truyện: số chương có bản dịch. */
export async function translationsByStory(): Promise<Map<string, number[]>> {
  const d = await db();
  const out = new Map<string, number[]>();
  let cur = await d.transaction('texts').store.openKeyCursor();
  while (cur) {
    const k = String(cur.key);
    if (k.endsWith('|tr:en')) {
      const [sid, idx] = k.split('|');
      const arr = out.get(sid) || [];
      arr.push(Number(idx));
      out.set(sid, arr);
    }
    cur = await cur.continue();
  }
  for (const a of out.values()) a.sort((x, y) => x - y);
  return out;
}

export async function deleteTranslations(storyId: string, idxs?: number[]) {
  const d = await db();
  const tx = d.transaction('texts', 'readwrite');
  if (idxs) for (const i of idxs) await tx.store.delete(`${storyId}|${i}|tr:en`);
  else {
    let cur = await tx.store.openCursor(IDBKeyRange.bound(`${storyId}|`, `${storyId}|￿`));
    while (cur) {
      if (String(cur.key).endsWith('|tr:en')) await cur.delete();
      cur = await cur.continue();
    }
  }
  await tx.done;
}
