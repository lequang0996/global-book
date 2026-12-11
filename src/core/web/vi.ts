/** Dịch chữ tiếng Trung của trang nguồn (tên truyện, thể loại, giới thiệu…) bằng bộ QT trên máy, có bộ nhớ tạm. */
import { engine } from '../qt/engine';
import { dictStore } from '../qt/dict';
import { db } from '../db';
import { unsealText } from '../vault';

const HAN = /[㐀-鿿]/;
const memo = new Map<string, string>();

/** Dịch nhiều đoạn một lúc; đoạn không có chữ Hán (hoặc chưa có từ điển) giữ nguyên. */
export async function viMany(texts: string[]): Promise<string[]> {
  const todo = [...new Set(texts.filter((s) => s && HAN.test(s) && !memo.has(s)))];
  if (todo.length && (await dictStore.ready())) {
    try {
      const res = await engine.translateLines(todo);
      todo.forEach((s, i) => memo.set(s, (res[i]?.text || s).replace(/^"|"$/g, '').trim()));
    } catch {
      /* giữ nguyên văn */
    }
  }
  return texts.map((s) => memo.get(s) ?? s);
}

/** Bản dịch đã có trong bộ nhớ tạm (đồng bộ, cho giao diện). */
export const viCached = (s: string) => memo.get(s) ?? s;

const zhMemo = new Map<string, string[]>();
const RANK: Record<string, number> = { name: 0, pronoun: 1, vp: 1 };

/**
 * Dịch ngược từ khoá tiếng Việt sang chữ Hán theo từ điển QT (để tìm trên trang Trung):
 * mọi cụm liên tiếp của từ khoá được dò trong nghĩa của Names/VietPhrase (ưu tiên Names), chữ lẻ dùng PhienAm;
 * liệt kê cách ghép (ít đoạn trước), dịch xuôi lại để kiểm tra, trả tối đa 3 ứng viên tốt nhất.
 * Từ khoá đã có chữ Hán hoặc chưa có từ điển thì giữ nguyên.
 */
export async function zhQuery(query: string): Promise<string[]> {
  const q = query.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!q || HAN.test(q)) return [query.trim()];
  // tên đã hiện trên màn hình (bảng xếp hạng, kết quả trước…) mà bản dịch khớp từ khoá: dùng đúng chữ Hán của tên đó
  // (từ điển có nhiều chữ cùng âm: "mãng hoang" -> 漭肓 thay vì 莽荒 của "Mãng hoang kỷ" 莽荒纪)
  const seen = fromSeen(q);
  const dict = await zhFromDict(q, query);
  return [...new Set([...seen, ...dict])].slice(0, 4);
}

/** Cụm chữ Hán trong các tên đã dịch (bộ nhớ tạm) có phần dịch khớp từ khoá; tối đa 2. */
function fromSeen(q: string): string[] {
  const want = q.split(' ');
  const out: string[] = [];
  for (const [zh, vi] of memo) {
    if (out.length >= 2) break;
    const words = vi.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const at = words.findIndex((_, i) => want.every((w, k) => words[i + k] === w));
    if (at < 0) continue;
    // tên Hán Việt thường một chữ một âm tiết: lấy đúng phần chữ Hán của từ khoá, lệch thì dùng cả tên
    const han = [...zh].filter((c) => HAN.test(c));
    const part = han.length === words.length ? han.slice(at, at + want.length).join('') : zh.trim();
    if (part && !out.includes(part)) out.push(part);
  }
  return out;
}

async function zhFromDict(q: string, query: string): Promise<string[]> {
  const hit = zhMemo.get(q);
  if (hit !== undefined) return hit;
  if (!(await dictStore.ready())) return [query.trim()];
  const syl = q.split(/[\s,.:;!?"'“”‘’()\-–—…]+/).filter(Boolean);
  const grams = new Set<string>();
  for (let i = 0; i < syl.length; i++) for (let j = i + 1; j <= Math.min(syl.length, i + 10); j++) grams.add(syl.slice(i, j).join(' '));
  // mọi nghĩa khớp của từng cụm (Names, VietPhrase, user), rồi PhienAm cho từng âm tiết
  const opts = new Map<string, Map<string, number>>(); // cụm -> {chữ Hán: hạng}
  const offer = (gram: string, zh: string, rank: number) => {
    let m = opts.get(gram);
    if (!m) opts.set(gram, (m = new Map()));
    if (!m.has(zh) || m.get(zh)! > rank) m.set(zh, rank);
  };
  const scan = (table: string, key: string, value: string) => {
    for (const part of value.split(/[/|]/)) {
      const v = part.normalize('NFC').toLowerCase().trim();
      if (v && grams.has(v)) offer(v, key, RANK[table] ?? 1);
    }
  };
  const d = await db();
  // đọc hết rồi mới giải mã (giao dịch IndexedDB tự đóng khi chờ việc khác)
  for (const row of (await d.getAll('dict')) as { key: string; data: unknown }[]) {
    const table = row.key.slice(0, row.key.indexOf(':'));
    if (!(table in RANK)) continue;
    for (const line of (await unsealText(row.data)).split('\n')) {
      const p = line.indexOf('=');
      if (p > 0) scan(table, line.slice(0, p), line.slice(p + 1));
    }
  }
  for (const [table, m] of await dictStore.loadOverlay()) for (const [k, v] of m) if (v && table in RANK) scan(table, k, v);
  const want = new Set(syl);
  for (const [ch, reading] of await dictStore.phienAm()) {
    for (const r of reading.split(/[/|,]/)) {
      const v = r.normalize('NFC').toLowerCase().trim();
      if (want.has(v)) offer(v, ch, 2);
    }
  }
  // các lựa chọn của một cụm: hạng tốt trước, số chữ Hán = số âm tiết trước, tối đa 6
  const choices = (gram: string) => {
    const n = gram.split(' ').length;
    return [...(opts.get(gram) || [])]
      .sort((a, b) => a[1] - b[1] || +(a[0].length !== n) - +(b[0].length !== n))
      .slice(0, 6)
      .map((x) => x[0]);
  };
  // liệt kê cách ghép (ít đoạn trước), tối đa 120 chuỗi ứng viên
  const cands: { zh: string; segs: number }[] = [];
  const walk = (i: number, acc: string, segs: number) => {
    if (cands.length >= 120) return;
    if (i === syl.length) return void cands.push({ zh: acc, segs });
    for (let j = Math.min(syl.length, i + 10); j > i; j--) for (const zh of choices(syl.slice(i, j).join(' '))) walk(j, acc + zh, segs + 1);
  };
  walk(0, '', 0);
  cands.sort((a, b) => a.segs - b.segs);
  let out = [...new Set(cands.map((c) => c.zh))];
  // kiểm tra bằng cách dịch xuôi lại: chuỗi nào cho đúng từ khoá thì xếp lên đầu
  if (out.length > 1) {
    const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    try {
      const res = await engine.translateLines(out);
      const ok = out.filter((_, i) => norm(res[i]?.text || '') === norm(q));
      out = [...ok, ...out.filter((x) => !ok.includes(x))];
    } catch {
      /* giữ thứ tự */
    }
  }
  out = out.slice(0, 3);
  if (!out.length) out = [query.trim()];
  zhMemo.set(q, out);
  return out;
}
