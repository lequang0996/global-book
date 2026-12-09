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
import { blobGet, blobSet, kvGet, kvSet } from './db';
import { remote, driveDownloadUrl, type RemoteFile } from './remote';
import { saveConfigFiles, CONFIG_FILES, type ConfigFile } from './config';
import { dictStore } from './qt/dict';
import { isNative } from './platform';
import ResWorker from '../workers/resources.worker?worker';
import { PIPER_VOICES, refreshPiperReady } from './piper';
import { seal } from './vault';

export type ResState = 'idle' | 'checking' | 'downloading' | 'ready' | 'error';
export interface ResStatus {
  state: ResState;
  step: string;
  progress: number; // 0..1 của bước hiện tại
  done: number;
  total: number;
  error: string;
}
export const resStatus = signal<ResStatus>({ state: 'idle', step: '', progress: 0, done: 0, total: 0, error: '' });
export const dictReady = signal(false);
export const lacReady = signal(false);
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
const VAULT_VER = 1;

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

export async function refreshReadyFlags() {
  const meta = await kvGet<Record<string, string>>('res:dicts', {});
  const tables = new Set(Object.keys(meta).map((k) => dictTableFor(k)).filter(Boolean));
  const ok = ['name', 'vp', 'phienam'].every((t) => tables.has(t as any));
  if (ok) await blobSet('dict:meta', JSON.stringify(meta));
  dictReady.value = ok || !!(await blobGet('dict:meta'));
  lacReady.value = !!(await blobGet('lac:weights'));
  await refreshPiperReady();
}

/** Giọng Piper trên Drive (thư mục Voices): "<giọng>.onnx" + "<giọng>.onnx.json" cho mỗi giọng trong PIPER_VOICES. */
function voiceFiles(voices: RemoteFile[] | undefined) {
  const out: { name: string; onnx: RemoteFile; json: RemoteFile; version: string }[] = [];
  for (const name of Object.values(PIPER_VOICES)) {
    const pick = (n: string) => (voices || []).find((f) => f.name.toLowerCase() === n.toLowerCase());
    const onnx = pick(`${name}.onnx`);
    const json = pick(`${name}.onnx.json`);
    if (onnx && json) out.push({ name, onnx, json, version: `${onnx.updated}|${json.updated}` });
  }
  return out;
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

/** Tải một file công khai trên Drive về bộ nhớ (native: tải bằng FileTransfer rồi đọc qua WebView). */
async function download(file: RemoteFile, onProgress: (p: number) => void): Promise<ArrayBuffer> {
  const url = driveDownloadUrl(file.id);
  if (isNative) {
    const path = `dl_${file.id}.bin`;
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
    const h = await FileTransfer.addListener('progress', (s) => {
      if (s.lengthComputable && s.contentLength) onProgress(s.bytes / s.contentLength);
      else if (file.size) onProgress(Math.min(0.99, s.bytes / file.size));
    });
    try {
      await FileTransfer.downloadFile({ url, path: uri, progress: true, readTimeout: 120000, connectTimeout: 30000 });
    } finally {
      await h.remove();
    }
    const res = await fetch(Capacitor.convertFileSrc(uri));
    const buf = await res.arrayBuffer();
    await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => {});
    if (buf.byteLength < 64 && file.size > 64) throw new Error('DOWNLOAD_FAILED');
    return buf;
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.arrayBuffer();
}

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
  if (!remote.available()) {
    setStatus({ state: essentialsReady() ? 'ready' : 'error', error: essentialsReady() ? '' : 'NO_PROXY' });
    return;
  }
  setStatus({ state: 'checking', step: 'manifest', progress: 0, error: '' });
  try {
    // 1. cấu hình
    try {
      const cfg = await remote.config();
      const files: Partial<Record<ConfigFile, string>> = {};
      for (const f of CONFIG_FILES) if (typeof cfg.files[f] === 'string') files[f] = cfg.files[f];
      await saveConfigFiles(files, cfg.version);
      cfgSynced.value = true;
    } catch {
      /* dùng bản đã lưu */
    }
    // 2. từ điển + model
    const man = await remote.manifest();
    // dữ liệu tải từ bản cũ (chưa mã hoá) -> tải lại một lần để lưu dạng mã hoá
    const resealing = (await kvGet<number>('res:vault', 0)) !== VAULT_VER;
    if (resealing) force = true;
    const meta = force ? {} : await kvGet<Record<string, string>>('res:dicts', {});
    const todo = man.dicts.filter((f) => dictTableFor(f.name) && meta[f.name] !== f.updated);
    const lac = lacFiles(man.ner);
    const lacMeta = await kvGet<string>('res:lac', '');
    const needLac = !!lac && (force || lacMeta !== lac.version || !(await blobGet('lac:weights')));
    // giọng đọc Piper: tải tự động lần đầu (dùng được với gói Pro), tải lại khi file trên Drive đổi
    const vMeta = force ? {} : await kvGet<Record<string, string>>('res:voices', {});
    const vTodo = [];
    for (const v of voiceFiles(man.voices)) if (vMeta[v.name] !== v.version || !(await blobGet(`voice:${v.name}:onnx`))) vTodo.push(v);
    const total = todo.length + (needLac ? 1 : 0) + vTodo.length;
    if (!total) {
      await kvSet('res:vault', VAULT_VER);
      retryCount = 0;
      setStatus({ state: 'ready', step: '', progress: 1 });
      await refreshReadyFlags();
      return;
    }
    setStatus({ state: 'downloading', total, done: 0 });
    // tải file nhỏ trước, VietPhrase cuối cùng
    todo.sort((a, b) => a.size - b.size);
    let done = 0;
    for (const f of todo) {
      setStatus({ step: f.name, progress: 0, done });
      const buf = await download(f, (p) => setStatus({ progress: p * 0.6 }));
      setStatus({ step: f.name, progress: 0.6 });
      await runWorker({ type: 'dict', table: dictTableFor(f.name), buf }, [buf], (p) => setStatus({ progress: 0.6 + p * 0.4 }));
      meta[f.name] = f.updated;
      await kvSet('res:dicts', meta);
      done++;
    }
    dictStore.invalidate();
    if (needLac && lac) {
      setStatus({ step: 'NER', progress: 0, done });
      const totalSize = lac.files.reduce((a, f) => a + (f.size || 1), 0) || 1;
      let got = 0;
      const bufs: Record<string, ArrayBuffer> = {};
      for (const f of lac.files) {
        const share = (f.size || 1) / totalSize;
        bufs[f.name] = await download(f, (p) => setStatus({ step: f.name, progress: (got + p * share) * 0.8 }));
        got += share;
      }
      const zip = lac.files.length === 1 && /\.zip$/i.test(lac.files[0].name) ? bufs[lac.files[0].name] : undefined;
      const msg = zip ? { type: 'lac', buf: zip } : { type: 'lac', files: bufs };
      await runWorker(msg, Object.values(bufs), () => {});
      await kvSet('res:lac', lac.version);
      done++;
    }
    await refreshReadyFlags(); // từ điển + NER sẵn sàng trước, giọng đọc tải sau
    for (const v of vTodo) {
      setStatus({ step: v.onnx.name, progress: 0, done });
      const json = new TextDecoder().decode(await download(v.json, () => {}));
      const onnx = await download(v.onnx, (p) => setStatus({ progress: p }));
      await blobSet(`voice:${v.name}:onnx`, await seal(onnx));
      await blobSet(`voice:${v.name}:json`, await seal(json));
      vMeta[v.name] = v.version;
      await kvSet('res:voices', vMeta);
      done++;
    }
    await refreshReadyFlags();
    await kvSet('res:vault', VAULT_VER);
    retryCount = 0;
    setStatus({ state: 'ready', step: '', progress: 1, done });
  } catch (e) {
    await refreshReadyFlags();
    setStatus({ state: 'error', error: (e as Error).message || String(e) });
    scheduleRetry();
  }
}
