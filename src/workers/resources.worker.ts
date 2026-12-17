/// <reference lib="webworker" />
/**
 * Worker nạp tài nguyên tải về vào IndexedDB:
 *  - từ điển name/pronoun/vp -> chia xô theo ký tự đầu (dict store)
 *  - phienam/rule -> lưu nguyên văn bản (blobs)
 *  - model LAC (analyzer.zip hoặc file rời) -> lưu trọng số + từ điển model (blobs)
 */
import { unzipSync, strFromU8 } from 'fflate';
import { db } from '../core/db';
import { bucketize } from '../core/qt/dict';
import { decodeText } from '../core/text';
import { seal } from '../core/vault';

type Msg =
  | { type: 'dict'; table: 'name' | 'pronoun' | 'vp' | 'phienam' | 'rule'; buf: ArrayBuffer }
  | { type: 'lac'; buf?: ArrayBuffer; files?: Record<string, ArrayBuffer> }
  | { type: 'mt'; buf: ArrayBuffer };

async function storeDict(table: 'name' | 'pronoun' | 'vp', text: string) {
  const buckets = bucketize(text);
  const d = await db();
  {
    const tx = d.transaction('dict', 'readwrite');
    let cur = await tx.store.openCursor(IDBKeyRange.bound(`${table}:`, `${table}:￿`));
    while (cur) {
      await cur.delete();
      cur = await cur.continue();
    }
    await tx.done;
  }
  const entries = [...buckets.entries()];
  const BATCH = 1500;
  for (let i = 0; i < entries.length; i += BATCH) {
    // mã hoá trước (ngoài giao dịch IndexedDB: giao dịch tự đóng khi chờ việc không phải IndexedDB)
    const rows = await Promise.all(entries.slice(i, i + BATCH).map(async ([first, lines]) => ({ key: `${table}:${first}`, data: await seal(lines.join('\n')) })));
    const tx = d.transaction('dict', 'readwrite');
    for (const r of rows) void tx.store.put(r);
    await tx.done;
    postMessage({ type: 'progress', p: Math.min(1, (i + BATCH) / entries.length) });
  }
  return entries.length;
}

self.onmessage = async (e: MessageEvent<Msg>) => {
  const m = e.data;
  try {
    const d = await db();
    if (m.type === 'dict') {
      const text = decodeText(m.buf);
      if (m.table === 'phienam' || m.table === 'rule') {
        await d.put('blobs', { key: `dict:${m.table}`, data: await seal(text), at: Date.now() });
        postMessage({ type: 'done', count: text.length });
      } else {
        const n = await storeDict(m.table, text);
        postMessage({ type: 'done', count: n });
      }
    } else if (m.type === 'lac') {
      // analyzer.zip, hoặc các file model để rời trên Drive (khoá = tên file)
      const files: Record<string, Uint8Array> = m.buf ? unzipSync(new Uint8Array(m.buf)) : {};
      if (m.files) {
        for (const [name, b] of Object.entries(m.files)) {
          files[/\.(bin|dic)$/i.test(name) ? `model/${name}` : name] = new Uint8Array(b);
        }
      }
      const need = ['model/lac_weights.bin', 'model/word.dic', 'model/tag.dic', 'model/q2b.dic'];
      for (const n of need) if (!files[n]) throw new Error(`Model NER thiếu ${n}`);
      const w = files['model/lac_weights.bin'];
      const weights = w.buffer.slice(w.byteOffset, w.byteOffset + w.byteLength);
      await d.put('blobs', { key: 'lac:weights', data: await seal(weights as ArrayBuffer), at: Date.now() });
      for (const [k, f] of [
        ['lac:word', 'model/word.dic'],
        ['lac:tag', 'model/tag.dic'],
        ['lac:q2b', 'model/q2b.dic'],
        ['lac:nhanxung', 'nhanxung.txt'],
        ['lac:phienam', 'phienam.txt'],
      ] as const) {
        if (files[f]) await d.put('blobs', { key: k, data: await seal(strFromU8(files[f]).replace(/^﻿/, '')), at: Date.now() });
      }
      postMessage({ type: 'done', count: weights.byteLength });
    } else if (m.type === 'mt') {
      // HachimiMT (hachimi.zip: encoder.onnx, decoder.onnx, tok.json)
      const files = unzipSync(new Uint8Array(m.buf));
      for (const n of ['encoder.onnx', 'decoder.onnx', 'tok.json']) if (!files[n]) throw new Error(`HachimiMT thiếu ${n}`);
      const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
      const parts = [['mt:enc', 'encoder.onnx'], ['mt:dec', 'decoder.onnx'], ['mt:tok', 'tok.json']] as const;
      for (let i = 0; i < parts.length; i++) {
        const [k, n] = parts[i];
        const data = n === 'tok.json' ? await seal(strFromU8(files[n])) : await seal(ab(files[n]));
        await d.put('blobs', { key: k, data, at: Date.now() });
        postMessage({ type: 'progress', p: (i + 1) / parts.length });
      }
      // bộ chạy ONNX (WebAssembly) đi kèm model trong gói tài nguyên GitHub (không đóng trong app cho nhẹ)
      if (files['ort.wasm']) await d.put('blobs', { key: 'mt:wasm', data: ab(files['ort.wasm']), at: Date.now() });
      postMessage({ type: 'done', count: m.buf.byteLength });
    }
  } catch (err) {
    postMessage({ type: 'error', message: (err as Error).message || String(err) });
  }
};
