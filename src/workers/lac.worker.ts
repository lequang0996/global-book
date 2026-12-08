/// <reference lib="webworker" />
/**
 * Worker chạy model LAC (xem src/core/ner/lacCore.ts). Trọng số + từ điển model lấy từ IndexedDB
 * (tải từ thư mục NER trên Drive). Mỗi tin nhắn: nguyên văn một chương (đã xoá rác) -> {cụm: {loại: số lần}}.
 */
import { db } from '../core/db';
import { LacModel, tagChapter } from '../core/ner/lacCore';

let model: LacModel | null = null;

async function load(): Promise<LacModel> {
  if (model) return model;
  const d = await db();
  const w = await d.get('blobs', 'lac:weights');
  if (!w || !(w.data instanceof ArrayBuffer)) throw new Error('LAC_MISSING');
  const txt = async (k: string) => {
    const b = await d.get('blobs', k);
    return b && typeof b.data === 'string' ? b.data : '';
  };
  model = new LacModel({ weights: w.data, word: await txt('lac:word'), tag: await txt('lac:tag'), q2b: await txt('lac:q2b'), nhanxung: await txt('lac:nhanxung') });
  return model;
}

self.onmessage = async (e: MessageEvent<{ id: number; lines: string[] }>) => {
  const { id, lines } = e.data;
  try {
    const res = tagChapter(await load(), lines);
    postMessage({ id, ok: true, res });
  } catch (err) {
    postMessage({ id, ok: false, error: (err as Error).message || String(err) });
  }
};
