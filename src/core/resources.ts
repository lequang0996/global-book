/**
 * Tải tài nguyên lần đầu từ kho Drive dùng chung (qua Apps Script):
 *  - Cấu hình biên tập (5 file)  -> mỗi lần mở app kiểm tra bản mới
 *  - Từ điển QT (Names, PhienAm, Pronouns, Rule, VietPhrase) -> tải 1 lần, tải lại khi file trên Drive đổi
 *  - Model NER (zip hoặc file rời) -> tải 1 lần, tải lại khi file trên Drive đổi
 * Chạy ngầm: kiểm tra khi mở app, khi quay lại app (tối đa 30 phút/lần) và tự thử lại khi lỗi.
 * Chỉ dùng dữ liệu từ kho Drive, không có nhập thủ công.
 */
import { signal } from '@preact/signals';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { FileTransfer } from '@capacitor/file-transfer';
import { blobGet, blobSet, db, kvGet, kvSet } from './db';
import { unseal, seal } from './vault';
import { unzipSync, strFromU8 } from 'fflate';
import { nativeModelVer, putNativeModel } from './mt/hachimi';
import { remote, driveDownloadUrl, dlMirrorUrl, type RemoteFile, type Manifest } from './remote';
import { fetchPackManifest, openPart, PACK_BASES } from './pack';
import { saveConfigFiles, CONFIG_FILES, type ConfigFile } from './config';
import { dictStore } from './qt/dict';
import { isNative } from './platform';
import ResWorker from '../workers/resources.worker?worker';

export type ResState = 'idle' | 'checking' | 'downloading' | 'ready' | 'error';
export interface ResStatus {
  state: ResState;
  step: string;
  progress: number; // 0..1 của bước hiện tại
  done: number;
  total: number;
  error: string;
  bytes: number; // số byte đã tải (mọi file đang tải song song)
  totalBytes: number; // tổng dung lượng cần tải (0 = chưa biết)
}
export const resStatus = signal<ResStatus>({ state: 'idle', step: '', progress: 0, done: 0, total: 0, error: '', bytes: 0, totalBytes: 0 });

/** % chung: tải về chiếm 70% (theo số byte), nạp vào máy 30% (theo số file đã nạp). */
export function resPercent(st: ResStatus): number {
  if (st.state !== 'downloading') return 0;
  const dl = st.totalBytes > 0 ? Math.min(1, st.bytes / st.totalBytes) : 0;
  const proc = Math.min(1, (st.done + st.progress) / Math.max(1, st.total));
  return Math.round((dl * 0.7 + proc * 0.3) * 100);
}

/** Số MB, một chữ số thập phân. */
export const fmtMB = (b: number) => (b / 1048576).toFixed(1);
export const dictReady = signal(false);
export const lacReady = signal(false);
/** HachimiMT (biên tập tiếng Việt trên máy) đã có trên máy */
export const mtReady = signal(false);
export const cfgSynced = signal(false);

const DICT_FILES: Record<string, 'name' | 'pronoun' | 'vp' | 'phienam' | 'rule'> = {
  'names.txt': 'name',
  'name.txt': 'name',
  'pronouns.txt': 'pronoun',
  'vietphrase.txt': 'vp',
  'phienam.txt': 'phienam',
  'rule.txt': 'rule',
};

export function dictTableFor(fileName: string) {
  const n = fileName.toLowerCase().replace(/_merged/, '');
  return DICT_FILES[n];
}

/** Phiên bản lưu trữ mã hoá (vault.ts); đổi số này thì app tải lại và mã hoá lại dữ liệu. */
const VAULT_VER = 2; // 2: khoá cố định (bản 1 dùng khoá đổi theo từng bản build)

const LAC_NEED = ['lac_weights.bin', 'word.dic', 'tag.dic', 'q2b.dic'];
const LAC_OPT = ['nhanxung.txt', 'phienam.txt'];

/** Model NER trên Drive: analyzer.zip, hoặc các file model để rời (lac_weights.bin, word.dic, tag.dic, q2b.dic). */
function lacFiles(ner: RemoteFile[]): { files: RemoteFile[]; version: string } | null {
  const zip = ner.find((f) => /analyzer\.zip$/i.test(f.name));
  if (zip) return { files: [zip], version: zip.updated };
  const pick = (n: string) => ner.find((f) => f.name.toLowerCase() === n);
  const need = LAC_NEED.map(pick);
  if (need.some((f) => !f)) return null;
  const files = [...(need as RemoteFile[]), ...(LAC_OPT.map(pick).filter(Boolean) as RemoteFile[])];
  return { files, version: files.map((f) => `${f.name}@${f.updated}`).join('|') };
}

/** Giải mã thử dữ liệu đã lưu (phiên âm, hoặc model NER); chưa có gì thì coi là ổn. */
async function vaultOk(): Promise<boolean> {
  if ((await kvGet<number>('res:vault', 0)) !== VAULT_VER && (await blobGet('dict:meta'))) return false;
  const b = (await blobGet('dict:phienam')) || (await blobGet('lac:tag'));
  if (!b) return true;
  try {
    await unseal(b.data);
    return true;
  } catch {
    return false;
  }
}

export async function refreshReadyFlags() {
  const meta = await kvGet<Record<string, string>>('res:dicts', {});
  const tables = new Set(Object.keys(meta).map((k) => dictTableFor(k)).filter(Boolean));
  const ok = ['name', 'vp', 'phienam'].every((t) => tables.has(t as any));
  if (ok) await blobSet('dict:meta', JSON.stringify(meta));
  // dữ liệu mã hoá bằng khoá khác (bản cũ): coi như chưa có -> tải lại
  if (!(await vaultOk())) {
    await kvSet('res:vault', 0);
    dictReady.value = false;
    lacReady.value = false;
    return;
  }
  dictReady.value = ok || !!(await blobGet('dict:meta'));
  lacReady.value = !!(await blobGet('lac:weights'));
  // Android: model chỉ là file của code Android (bản cũ còn trong IndexedDB thì chép sang khi biên tập lần đầu)
  mtReady.value = !!(await blobGet('mt:tok')) && (!isNative || !!(await nativeModelVer()) || !!(await blobGet('mt:enc')));
  // giọng đọc Piper của bản cũ (đã bỏ tính năng): xoá để giải phóng bộ nhớ
  void db().then((d) => d.delete('blobs', IDBKeyRange.bound('voice:', 'voice:￿'))).catch(() => {});
}

function runWorker(msg: object, transfer: Transferable[], onProgress: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const w = new ResWorker();
    w.onmessage = (e: MessageEvent) => {
      const d = e.data;
      if (d.type === 'progress') onProgress(d.p);
      else if (d.type === 'done') {
        w.terminate();
        resolve();
      } else if (d.type === 'error') {
        w.terminate();
        reject(new Error(d.message));
      }
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message));
    };
    w.postMessage(msg, transfer);
  });
}

/** File trong gói GitHub: tải lần lượt từng phần (GitHub, lỗi thì jsDelivr), giải mã, ghép lại. */
async function packDownload(file: RemoteFile, onBytes: (got: number, total: number) => void): Promise<ArrayBuffer> {
  const parts = file.parts!;
  const total = parts.reduce((n, p) => n + p.n, 0);
  const out = new Uint8Array(file.size);
  let o = 0;
  let base = 0;
  for (const part of parts) {
    let enc: ArrayBuffer | null = null;
    let last: unknown;
    for (let k = 0; k < PACK_BASES.length * 2 && !enc; k++) {
      const url = PACK_BASES[(base + k) % PACK_BASES.length] + part.p;
      try {
        const f: RemoteFile = { name: part.p, id: part.p.slice(0, 24), size: part.n, updated: '' };
        const prog = (n: number) => onBytes(Math.min(total, sumBefore(parts, part) + n), total);
        enc = isNative ? await nativeDownload(f, url, prog, 30000, true) : await webDownload(f, prog, url);
        if (enc.byteLength !== part.n) throw new Error('DOWNLOAD_FAILED');
        if (k % PACK_BASES.length) base = (base + k) % PACK_BASES.length; // nguồn này chạy được: các phần sau dùng luôn
      } catch (e) {
        enc = null;
        last = e;
      }
    }
    if (!enc) throw last instanceof Error ? last : new Error('DOWNLOAD_FAILED');
    const plain = new Uint8Array(await openPart(enc));
    if (o + plain.length > out.length) throw new Error('PACK_SIZE');
    out.set(plain, o);
    o += plain.length;
  }
  if (o !== file.size) throw new Error('PACK_SIZE');
  onBytes(total, total);
  return out.buffer;
}
const sumBefore = (parts: { p: string; n: number }[], cur: { p: string }) => {
  let n = 0;
  for (const p of parts) {
    if (p === cur) break;
    n += p.n;
  }
  return n;
};

/** Gói tài nguyên GitHub (nguồn mặc định): manifest + cấu hình. Lỗi thì null (dùng Apps Script / Drive). */
async function packManifest(): Promise<{ man: Manifest; cfg: { files: Record<string, string>; version: string } } | null> {
  try {
    const m = await fetchPackManifest(async (url) => {
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    return { man: { dicts: m.dicts, ner: m.ner, config: [] }, cfg: m.config };
  } catch {
    return null;
  }
}

/** Tải một file về bộ nhớ, báo số byte đã nhận (native: FileTransfer rồi đọc qua WebView). Gói GitHub trước, Drive dự phòng. */
async function download(file: RemoteFile, onBytes: (got: number, total: number) => void): Promise<ArrayBuffer> {
  if (file.parts) return packDownload(file, onBytes);
  const mirror = isNative ? dlMirrorUrl(file) : '';
  if (mirror) {
    try {
      return await nativeDownload(file, mirror, onBytes, 3000, true);
    } catch {
      /* không có kho cache (máy thật, BlueStacks): tải Drive */
    }
  }
  return isNative ? nativeDownload(file, driveDownloadUrl(file.id), onBytes) : webDownload(file, onBytes);
}

async function nativeDownload(file: RemoteFile, url: string, onBytes: (got: number, total: number) => void, connectTimeout = 30000, exact = false): Promise<ArrayBuffer> {
  const path = `dl_${file.id}.bin`;
  const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
  // listener dùng chung cho mọi lượt tải: chỉ nhận sự kiện của đúng file này
  const h = await FileTransfer.addListener('progress', (s) => {
    if (s.url && s.url !== url) return;
    onBytes(s.bytes, s.lengthComputable && s.contentLength ? s.contentLength : file.size || 0);
  });
  try {
    await FileTransfer.downloadFile({ url, path: uri, progress: true, readTimeout: 120000, connectTimeout });
  } finally {
    await h.remove();
  }
  const res = await fetch(Capacitor.convertFileSrc(uri));
  const buf = await res.arrayBuffer();
  await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => {});
  if (buf.byteLength < 64 && file.size > 64) throw new Error('DOWNLOAD_FAILED');
  if (exact && file.size && buf.byteLength !== file.size) throw new Error('DOWNLOAD_FAILED');
  onBytes(buf.byteLength, buf.byteLength);
  return buf;
}

async function webDownload(file: RemoteFile, onBytes: (got: number, total: number) => void, url = driveDownloadUrl(file.id)): Promise<ArrayBuffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length')) || file.size || 0;
  if (!r.body) {
    const b = await r.arrayBuffer();
    onBytes(b.byteLength, b.byteLength);
    return b;
  }
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onBytes(got, total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const part of parts) {
    out.set(part, o);
    o += part.length;
  }
  onBytes(got, got);
  return out.buffer;
}

/** Chạy fn cho từng phần tử, tối đa `limit` cùng lúc; trả về promise của từng phần tử theo đúng thứ tự. */
function startLimited<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R>[] {
  let running = 0;
  const waiting: (() => void)[] = [];
  const slot = async () => {
    while (running >= limit) await new Promise<void>((r) => waiting.push(r));
    running++;
  };
  return items.map(async (x) => {
    await slot();
    try {
      return await fn(x);
    } finally {
      running--;
      waiting.shift()?.();
    }
  });
}

/** Số file Drive tải cùng lúc: mỗi file mất 1–2 giây chờ máy chủ trả byte đầu tiên, tải lần lượt thì cộng dồn chỗ chờ này. */
const DL_PARALLEL = 4;

function setStatus(p: Partial<ResStatus>) {
  resStatus.value = { ...resStatus.value, ...p };
}

/** Kiểm tra + tải những gì còn thiếu/đã cũ. force = tải lại tất cả từ điển. */
let lastCheck = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryCount = 0;
const RETRY_DELAYS = [15_000, 60_000, 180_000, 600_000];

/** Từ điển + model NER đã có trên máy: app chỉ hoạt động khi đủ (bắt buộc kết nối để tải lần đầu). */
export const essentialsReady = () => dictReady.value && lacReady.value;

function scheduleRetry() {
  clearTimeout(retryTimer);
  // chưa đủ tài nguyên bắt buộc -> thử lại dày (8 giây); đã đủ -> giãn dần
  const d = essentialsReady() ? RETRY_DELAYS[Math.min(retryCount, RETRY_DELAYS.length - 1)] : 8_000;
  retryCount++;
  retryTimer = setTimeout(() => void syncResources(), d);
}

// có mạng trở lại -> thử ngay
if (typeof window !== 'undefined') window.addEventListener('online', () => resStatus.value.state === 'error' && void syncResources());

/** Gọi khi app quay lại foreground: kiểm tra bản mới trên Drive nếu đã lâu chưa kiểm tra. */
export function syncIfStale(maxAgeMs = 30 * 60_000) {
  if (Date.now() - lastCheck > maxAgeMs) void syncResources();
}

export async function syncResources(force = false): Promise<void> {
  if (resStatus.value.state === 'checking' || resStatus.value.state === 'downloading') return;
  clearTimeout(retryTimer);
  lastCheck = Date.now();
  await refreshReadyFlags();
  setStatus({ state: 'checking', step: 'manifest', progress: 0, error: '', bytes: 0, totalBytes: 0 });
  // nguồn mặc định: gói tài nguyên mã hoá trên GitHub (`core/pack.ts`); lỗi thì Apps Script + Drive (dự phòng)
  const pack = await packManifest();
  if (!pack && !remote.available()) {
    setStatus({ state: essentialsReady() ? 'ready' : 'error', error: essentialsReady() ? '' : 'NO_PROXY' });
    return;
  }
  try {
    // 1. cấu hình + 2. danh sách từ điển/model (Apps Script: hỏi cùng lúc, mỗi lệnh mất vài giây)
    const cfgP = (pack ? Promise.resolve(pack.cfg) : remote.config()).then(
      async (cfg) => {
        const files: Partial<Record<ConfigFile, string>> = {};
        for (const f of CONFIG_FILES) if (typeof cfg.files[f] === 'string') files[f] = cfg.files[f];
        await saveConfigFiles(files, cfg.version);
        cfgSynced.value = true;
      },
      () => {
        /* dùng bản đã lưu */
      },
    );
    const man = pack ? pack.man : await remote.manifest();
    await cfgP;
    // dữ liệu tải từ bản cũ (chưa mã hoá) -> tải lại một lần để lưu dạng mã hoá
    const resealing = (await kvGet<number>('res:vault', 0)) !== VAULT_VER;
    if (resealing) force = true;
    const meta = force ? {} : await kvGet<Record<string, string>>('res:dicts', {});
    const todo = man.dicts.filter((f) => dictTableFor(f.name) && meta[f.name] !== f.updated);
    const lac = lacFiles(man.ner);
    const lacMeta = await kvGet<string>('res:lac', '');
    const needLac = !!lac && (force || lacMeta !== lac.version || !(await blobGet('lac:weights')));
    // HachimiMT: hachimi.zip trong thư mục NER, tải cùng lượt đầu tiên (không bắt buộc để mở app)
    const mt = man.ner.find((f) => /^hachimi\.zip$/i.test(f.name));
    const needMt =
      !!mt &&
      (force ||
        (await kvGet<string>('res:mt', '')) !== mt.updated ||
        !(await blobGet('mt:tok')) ||
        (isNative && !(await nativeModelVer()) && !(await blobGet('mt:enc'))));
    const total = todo.length + (needLac ? 1 : 0) + (needMt ? 1 : 0);
    if (!total) {
      await kvSet('res:vault', VAULT_VER);
      retryCount = 0;
      setStatus({ state: 'ready', step: '', progress: 1 });
      await refreshReadyFlags();
      return;
    }
    // file nhỏ trước, VietPhrase cuối cùng; mọi file (từ điển + model) tải song song, nạp vào máy lần lượt khi tải xong
    todo.sort((a, b) => a.size - b.size);
    const lacJobs = needLac && lac ? lac.files : [];
    const jobs = [...todo, ...lacJobs, ...(needMt && mt ? [mt] : [])];
    const got = new Map<string, number>();
    const size = new Map<string, number>(jobs.map((f) => [f.id, f.size || 0]));
    const sum = (m: Map<string, number>) => [...m.values()].reduce((x, y) => x + y, 0);
    setStatus({ state: 'downloading', total, done: 0, step: todo[0]?.name || 'NER', progress: 0, bytes: 0, totalBytes: sum(size) });
    const bufs = startLimited(jobs, DL_PARALLEL, (f) =>
      download(f, (n, t) => {
        got.set(f.id, n);
        if (t) size.set(f.id, t);
        setStatus({ bytes: sum(got), totalBytes: sum(size) });
      }),
    );
    bufs.forEach((p) => p.catch(() => {})); // lỗi được báo khi tới lượt nạp file đó
    let done = 0;
    for (let i = 0; i < todo.length; i++) {
      const f = todo[i];
      setStatus({ step: f.name, progress: 0, done });
      const buf = await bufs[i];
      await runWorker({ type: 'dict', table: dictTableFor(f.name), buf }, [buf], (p) => setStatus({ progress: p }));
      meta[f.name] = f.updated;
      await kvSet('res:dicts', meta);
      done++;
    }
    dictStore.invalidate();
    if (needLac && lac) {
      setStatus({ step: 'NER', progress: 0, done });
      const lb = await Promise.all(bufs.slice(todo.length, todo.length + lacJobs.length));
      const files: Record<string, ArrayBuffer> = {};
      lac.files.forEach((f, k) => (files[f.name] = lb[k]));
      const zip = lac.files.length === 1 && /\.zip$/i.test(lac.files[0].name) ? lb[0] : undefined;
      const msg = zip ? { type: 'lac', buf: zip } : { type: 'lac', files };
      await runWorker(msg, lb, (p) => setStatus({ progress: p }));
      await kvSet('res:lac', lac.version);
      done++;
    }
    if (needMt && mt) {
      setStatus({ step: 'HachimiMT', progress: 0, done });
      const buf = await bufs[jobs.length - 1];
      if (isNative) {
        // Android: model chỉ một bản, file của code Android (ONNX Runtime gốc); IndexedDB chỉ giữ bộ tách từ
        const files = unzipSync(new Uint8Array(buf));
        for (const n of ['encoder.onnx', 'decoder.onnx', 'tok.json']) if (!files[n]) throw new Error(`HachimiMT thiếu ${n}`);
        await putNativeModel({ enc: files['encoder.onnx'], dec: files['decoder.onnx'] }, `r:${mt.updated}`, (p) => setStatus({ progress: p }));
        await blobSet('mt:tok', await seal(strFromU8(files['tok.json'])));
        const d = await db();
        for (const k of ['mt:enc', 'mt:dec', 'mt:wasm']) await d.delete('blobs', k).catch(() => {});
      } else {
        await runWorker({ type: 'mt', buf }, [buf], (p) => setStatus({ progress: p }));
      }
      await kvSet('res:mt', mt.updated);
      done++;
    }
    await kvSet('res:vault', VAULT_VER);
    await refreshReadyFlags();
    retryCount = 0;
    setStatus({ state: 'ready', step: '', progress: 1, done });
  } catch (e) {
    await refreshReadyFlags();
    setStatus({ state: 'error', error: (e as Error).message || String(e) });
    scheduleRetry();
  }
}
