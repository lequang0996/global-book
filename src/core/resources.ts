/**
 * Tải tài nguyên lần đầu từ kho Drive dùng chung (qua Apps Script):
 *  - Cấu hình biên tập (5 file)  -> mỗi lần mở app kiểm tra bản mới
 *  - Từ điển QT (Names, PhienAm, Pronouns, Rule, VietPhrase) -> tải 1 lần, tải lại khi file trên Drive đổi
 *  - Model NER (analyzer.zip)    -> tải 1 lần
 * Có thể nhập file thủ công (Cài đặt -> Tài nguyên) khi không có mạng / chạy bản web.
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

export async function refreshReadyFlags() {
  const meta = await kvGet<Record<string, string>>('res:dicts', {});
  const tables = new Set(Object.keys(meta).map((k) => dictTableFor(k)).filter(Boolean));
  const ok = ['name', 'vp', 'phienam'].every((t) => tables.has(t as any));
  if (ok) await blobSet('dict:meta', JSON.stringify(meta));
  dictReady.value = ok || !!(await blobGet('dict:meta'));
  lacReady.value = !!(await blobGet('lac:weights'));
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
export async function syncResources(force = false): Promise<void> {
  if (resStatus.value.state === 'checking' || resStatus.value.state === 'downloading') return;
  await refreshReadyFlags();
  if (!remote.available()) {
    setStatus({ state: dictReady.value ? 'ready' : 'error', error: dictReady.value ? '' : 'NO_PROXY' });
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
    } catch {
      /* dùng bản đã lưu */
    }
    // 2. từ điển + model
    const man = await remote.manifest();
    const meta = force ? {} : await kvGet<Record<string, string>>('res:dicts', {});
    const todo = man.dicts.filter((f) => dictTableFor(f.name) && meta[f.name] !== f.updated);
    const lacFile = man.ner.find((f) => /analyzer\.zip$/i.test(f.name));
    const lacMeta = await kvGet<string>('res:lac', '');
    const needLac = !!lacFile && (force || lacMeta !== lacFile.updated || !(await blobGet('lac:weights')));
    const total = todo.length + (needLac ? 1 : 0);
    if (!total) {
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
    if (needLac && lacFile) {
      setStatus({ step: lacFile.name, progress: 0, done });
      const buf = await download(lacFile, (p) => setStatus({ progress: p * 0.8 }));
      await runWorker({ type: 'lac', buf }, [buf], () => {});
      await kvSet('res:lac', lacFile.updated);
      done++;
    }
    await refreshReadyFlags();
    setStatus({ state: 'ready', step: '', progress: 1, done });
  } catch (e) {
    await refreshReadyFlags();
    setStatus({ state: 'error', error: (e as Error).message || String(e) });
  }
}

/** Nhập thủ công một file từ điển (.txt) hoặc analyzer.zip. */
export async function importResourceFile(name: string, buf: ArrayBuffer): Promise<string> {
  if (/\.zip$/i.test(name)) {
    await runWorker({ type: 'lac', buf }, [buf], () => {});
    await kvSet('res:lac', `manual:${Date.now()}`);
    await refreshReadyFlags();
    return 'lac';
  }
  const table = dictTableFor(name);
  if (!table) throw new Error('UNKNOWN_FILE');
  await runWorker({ type: 'dict', table, buf }, [buf], (p) => setStatus({ progress: p }));
  const meta = await kvGet<Record<string, string>>('res:dicts', {});
  meta[name] = `manual:${Date.now()}`;
  await kvSet('res:dicts', meta);
  dictStore.invalidate();
  await refreshReadyFlags();
  return table;
}
