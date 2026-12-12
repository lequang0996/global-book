/**
 * Sao lưu / khôi phục dữ liệu trên máy (mọi gói): truyện, chương, nội dung (nguyên văn, biên tập, bản dịch),
 * từ điển riêng của truyện, chỉnh sửa từ điển chung và tiến độ đọc. Không gồm tài nguyên dịch (tải lại từ kho).
 *  - File .gbk (JSON nén gzip) lưu vào nơi người dùng chọn qua bảng Chia sẻ, khôi phục được trên điện thoại bất kỳ.
 *    Không gồm API key, gói đăng ký và kim cương.
 *  - Bản tự động (autoBackup) trong thư mục riêng của app, được Android Auto Backup đưa lên tài khoản Google của
 *    người dùng: xoá app cài lại (cùng tài khoản) thì app tự khôi phục (autoRestore), gồm cả kim cương và API key.
 */
import { Filesystem, Directory } from '@capacitor/filesystem';
import { db } from './db';
import { settings, patchSettings, type Settings } from './settings';
import { saveFile, stamp } from './files';
import { isNative } from './platform';
import { bytesToBase64 } from './epubWrite';
import { seal, unseal, isSealed } from './vault';
import { WALLET_KEYS } from './wallet';

const STORES = ['stories', 'chapters', 'texts', 'names', 'overlay', 'kv', 'blobs'] as const;
type StoreName = (typeof STORES)[number];
const SETTING_KEYS: (keyof Settings)[] = [
  'theme', 'readLang', 'fontSize', 'lineHeight', 'paper',
  'ttsRate', 'ttsPitch', 'ttsVoice', 'ttsAutoNext', 'nerMinLen', 'nerMaxLen', 'nerMinFreq', 'nerTypes', 'sleepCustom',
];
/** Thêm vào bản tự động (chỉ khôi phục trên cùng tài khoản Google). */
const AUTO_KEYS: (keyof Settings)[] = [
  'uiLang', 'introSeen', 'launches', 'geminiKeys', 'stones', 'stonesDay', 'stonesToday', 'checkinDay', 'checkinStreak',
  'exportMonth', 'exportCount', 'dictMonth', 'dictCount',
];
const skipKv = (k: string) => /^(ner\d*:|res:|wallet:)/.test(k);
/** Blob riêng của người dùng (xoá rác riêng); tài nguyên tải về (từ điển, model) không sao lưu. */
const keepBlob = (k: string) => k === 'local:junk';
const keep = (s: StoreName, r: unknown) => {
  const k = String((r as { key: string }).key);
  return s === 'kv' ? !skipKv(k) : s === 'blobs' ? keepBlob(k) : true;
};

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
/** File .gbk: gzip rồi mã hoá AES-GCM (vault.ts) để không mở ra sửa được (kim cương trong bản tự động). */
async function pack(file: BackupFile): Promise<Uint8Array> {
  return new Uint8Array(await seal((await gzip(JSON.stringify(file))).slice().buffer as ArrayBuffer));
}

async function gunzip(buf: ArrayBuffer): Promise<string> {
  const b = new Uint8Array(buf);
  if (b[0] === 0x1f && b[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const ds = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(ds).text();
  }
  return new TextDecoder().decode(b);
}

async function collect(keys: (keyof Settings)[]): Promise<BackupFile> {
  const d = await db();
  const data = {} as Record<StoreName, unknown[]>;
  for (const s of STORES) data[s] = ((await d.getAll(s)) as unknown[]).filter((r) => keep(s, r));
  const st: Partial<Settings> = {};
  for (const k of keys) (st as Record<string, unknown>)[k] = settings.value[k];
  return { app: 'global-book', v: 1, at: Date.now(), settings: st, data };
}

export async function createBackup(dialogTitle: string): Promise<{ stories: number; chapters: number }> {
  const file = await collect(SETTING_KEYS);
  const bytes = await pack(file);
  await saveFile(`GlobalBook_${stamp()}.gbk`, bytes, 'application/octet-stream', dialogTitle);
  return { stories: file.data.stories.length, chapters: file.data.chapters.length };
}

// ---- bản tự động cho Android Auto Backup (giới hạn 25 MB mỗi app) ----
const AUTO_PATH = 'autobackup/globalbook.gbk';
const AUTO_MAX = 20 * 1024 * 1024;
let autoAt = 0;

/** Bỏ bớt nội dung lấy lại được khi quá giới hạn: trước là nguyên văn (tải lại được), sau là bản biên tập (có trên Drive). */
function shrink(file: BackupFile, kind: 'src' | 'edit') {
  const drop = new Set<string>();
  file.data.texts = file.data.texts.filter((r) => {
    const k = String((r as { key: string }).key);
    if (!k.endsWith(`|${kind}`)) return true;
    drop.add(k.slice(0, -kind.length - 1));
    return false;
  });
  const flag = kind === 'src' ? 'hasSource' : 'edited';
  file.data.chapters = file.data.chapters.map((c) => {
    const ch = c as { storyId: string; idx: number };
    return drop.has(`${ch.storyId}|${ch.idx}`) ? { ...ch, [flag]: false } : ch;
  });
}

/** Ghi bản sao lưu tự động (tối đa 1 lần / 10 phút, hoặc ngay khi force). */
export async function autoBackup(force = false): Promise<void> {
  if (!isNative || (!force && Date.now() - autoAt < 10 * 60_000)) return;
  autoAt = Date.now();
  try {
    const file = await collect([...SETTING_KEYS, ...AUTO_KEYS]);
    let bytes = await pack(file);
    for (const kind of ['src', 'edit'] as const) {
      if (bytes.length <= AUTO_MAX) break;
      shrink(file, kind);
      bytes = await pack(file);
    }
    if (bytes.length > AUTO_MAX) return;
    await Filesystem.writeFile({ path: AUTO_PATH, data: bytesToBase64(bytes), directory: Directory.Data, recursive: true });
  } catch {
    /* thử lại lần sau */
  }
}

/** Mở app lần đầu sau khi cài lại: chưa có truyện nào mà có bản tự động (Android vừa khôi phục) -> khôi phục. */
export async function autoRestore(): Promise<boolean> {
  if (!isNative) return false;
  try {
    const d = await db();
    if ((await d.count('stories')) > 0 || settings.value.launches > 1) return false;
    const r = await Filesystem.readFile({ path: AUTO_PATH, directory: Directory.Data });
    const b64 = typeof r.data === 'string' ? r.data : await (r.data as Blob).text();
    const bin = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    await restoreBackup(bin.buffer as ArrayBuffer, [...SETTING_KEYS, ...AUTO_KEYS]);
    return true;
  } catch {
    return false;
  }
}

/** Khôi phục: gộp vào dữ liệu hiện có (bản ghi trùng khoá được thay bằng bản trong file). */
export async function restoreBackup(buf: ArrayBuffer, keys: (keyof Settings)[] = SETTING_KEYS): Promise<{ stories: number; chapters: number }> {
  let file: BackupFile;
  // file của bản cũ (chưa mã hoá) sửa tay được: vẫn khôi phục truyện, nhưng không nhận kim cương / lượt
  const sealed = isSealed(buf);
  try {
    const raw = sealed ? await unseal(buf) : buf;
    file = JSON.parse(await gunzip(raw as ArrayBuffer));
  } catch {
    throw new Error('BAD_BACKUP');
  }
  if (!file || file.app !== 'global-book' || !file.data) throw new Error('BAD_BACKUP');
  const d = await db();
  for (const s of STORES) {
    const rows = file.data[s] || [];
    const tx = d.transaction(s, 'readwrite');
    for (const r of rows) {
      if (!keep(s, r)) continue;
      await tx.store.put(r as never);
    }
    await tx.done;
  }
  const st: Partial<Settings> = {};
  const walletKeys = new Set<string>(WALLET_KEYS);
  for (const k of keys) if (file.settings && k in file.settings && (sealed || !walletKeys.has(k))) (st as Record<string, unknown>)[k] = (file.settings as Record<string, unknown>)[k];
  patchSettings(st);
  return { stories: (file.data.stories || []).length, chapters: (file.data.chapters || []).length };
}

export interface SavedTr {
  idx: number;
  /** mã ngôn ngữ (en, ja…) */
  lang: string;
}
/** Bản dịch đã lưu (mọi ngôn ngữ), theo truyện: chương + ngôn ngữ. */
export async function translationsByStory(): Promise<Map<string, SavedTr[]>> {
  const d = await db();
  const out = new Map<string, SavedTr[]>();
  let cur = await d.transaction('texts').store.openKeyCursor();
  while (cur) {
    const m = /^(.+)\|(\d+)\|tr:([^|]+)$/.exec(String(cur.key));
    if (m) {
      const arr = out.get(m[1]) || [];
      arr.push({ idx: Number(m[2]), lang: m[3] });
      out.set(m[1], arr);
    }
    cur = await cur.continue();
  }
  for (const a of out.values()) a.sort((x, y) => x.idx - y.idx || x.lang.localeCompare(y.lang));
  return out;
}

/** Xoá bản dịch của truyện: items = các chương + ngôn ngữ cụ thể; bỏ trống = mọi bản dịch của truyện. */
export async function deleteTranslations(storyId: string, items?: SavedTr[]) {
  const d = await db();
  const tx = d.transaction('texts', 'readwrite');
  if (items) for (const it of items) await tx.store.delete(`${storyId}|${it.idx}|tr:${it.lang}`);
  else {
    let cur = await tx.store.openCursor(IDBKeyRange.bound(`${storyId}|`, `${storyId}|\uffff`));
    while (cur) {
      if (/\|tr:[^|]+$/.test(String(cur.key))) await cur.delete();
      cur = await cur.continue();
    }
  }
  await tx.done;
}
