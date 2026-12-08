/**
 * Gemini: biên tập, kiểm tra câu sót (Anh/Trung), dịch sang ngôn ngữ khác.
 *
 * Nguồn key:
 *  - Người dùng nhập API key ở Cài đặt (mỗi project Google Cloud một key) -> gọi thẳng Gemini API,
 *    tự xoay vòng key khi hết quota. Không có key -> báo lỗi 'nokey' (ứng dụng không có key mặc định).
 * Lỗi: hết quota -> đổi key/model; lỗi khác -> thử lại tối đa max_retries lần, cách nhau retry_delay giây;
 * lệch số dòng -> chia đôi đoạn rồi biên tập lại; một dòng vẫn lỗi -> giữ nguyên dòng gốc.
 */
import { appConfig } from './config';
import { settings } from './settings';
import { HttpError, httpText } from './http';
import { sleep } from './platform';

const API = 'https://generativelanguage.googleapis.com/v1beta/models/';
const SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT'].map(
  (category) => ({ category, threshold: 'BLOCK_ONLY_HIGH' }),
);

export class GeminiError extends Error {
  constructor(message: string, public code: 'quota' | 'key' | 'model' | 'other' | 'cancel' | 'nokey' | 'validate' = 'other') {
    super(message);
  }
}

export interface CancelToken {
  cancelled: boolean;
}

function models(): string[] {
  const g = appConfig.value.gemini;
  const own = settings.value.geminiModel.trim();
  const list = own ? [own] : g.models && g.models.length ? g.models : [g.model || 'gemini-3.6-flash'];
  return [...new Set(list.filter(Boolean))];
}

const blocked = new Map<string, number>(); // `${model}|${keyIdx}` -> hết hạn chặn
const deadKeys = new Set<number>();
let curKey = 0;

async function callOnce(model: string, keyIdx: number, system: string, text: string, json: boolean): Promise<string> {
  const g = appConfig.value.gemini;
  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text }] }],
    generationConfig: {
      temperature: Number(g.temperature ?? 0.3),
      maxOutputTokens: Number(g.max_output_tokens ?? 32768),
      ...(json ? { responseMimeType: 'application/json' } : {}),
      ...(g.thinking_budget != null ? { thinkingConfig: { thinkingBudget: Number(g.thinking_budget) } } : {}),
    },
    safetySettings: SAFETY,
  };
  const timeout = Number(g.request_timeout ?? 180) * 1000;
  let data: any;
  {
    const key = settings.value.geminiKeys[keyIdx];
    let raw: string;
    try {
      raw = await httpText(`${API}${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        timeoutMs: timeout,
      });
    } catch (e) {
      if (e instanceof HttpError) {
        let err: any = {};
        try {
          err = JSON.parse(e.body).error || {};
        } catch {
          /* không phải JSON */
        }
        const msg = String(err.message || e.body.slice(0, 200));
        const status = String(err.status || '');
        if (e.status === 429 || status === 'RESOURCE_EXHAUSTED' || /quota/i.test(msg)) throw new GeminiError(msg, 'quota');
        if (e.status === 404 || (e.status === 400 && /model/i.test(msg) && /not.*found/i.test(msg))) throw new GeminiError(msg, 'model');
        if (e.status === 401 || e.status === 403 || /api key not valid/i.test(msg)) throw new GeminiError(msg, 'key');
        throw new GeminiError(`HTTP ${e.status}: ${msg}`);
      }
      throw new GeminiError(String((e as Error).message || e));
    }
    data = JSON.parse(raw);
  }
  if (data?.promptFeedback?.blockReason) throw new GeminiError(`Blocked: ${data.promptFeedback.blockReason}`);
  const c0 = data?.candidates?.[0];
  if (!c0) throw new GeminiError('Empty response');
  const out = ((c0.content?.parts || []) as any[]).filter((p) => !p.thought).map((p) => p.text || '').join('');
  if (!out.trim()) throw new GeminiError(`Empty (finishReason=${c0.finishReason})`);
  if (c0.finishReason === 'MAX_TOKENS') throw new GeminiError('MAX_TOKENS');
  return out;
}

/** Gọi Gemini có xoay key/model + thử lại. validate trả về chuỗi lỗi nếu đầu ra không hợp lệ. */
export async function generate(
  system: string,
  text: string,
  opts: { validate?: (out: string) => string | null; json?: boolean; cancel?: CancelToken; log?: (m: string) => void } = {},
): Promise<string> {
  const g = appConfig.value.gemini;
  const maxRetries = Number(g.max_retries ?? 2);
  const delay = Number(g.retry_delay_seconds ?? 10) * 1000;
  const keys = settings.value.geminiKeys.filter((k) => k.trim());
  if (!keys.length) throw new GeminiError('NO_KEY', 'nokey');
  const keyIdxs = keys.map((_, i) => i);
  const failures = new Map<string, number>();
  const gaveUp = new Set<string>();
  const badModels = new Set<string>();
  let lastErr: GeminiError | null = null;
  for (;;) {
    if (opts.cancel?.cancelled) throw new GeminiError('cancelled', 'cancel');
    let pick: [string, number] | null = null;
    const now = Date.now();
    outer: for (const m of models()) {
      if (gaveUp.has(m) || badModels.has(m)) continue;
      for (let off = 0; off < keyIdxs.length; off++) {
        const k = keyIdxs[(curKey + off) % keyIdxs.length];
        if (deadKeys.has(k)) continue;
        if ((blocked.get(`${m}|${k}`) || 0) > now) continue;
        pick = [m, k];
        curKey = (curKey + off) % keyIdxs.length;
        break outer;
      }
    }
    if (!pick) throw lastErr || new GeminiError('All keys/models exhausted', 'quota');
    const [model, k] = pick;
    try {
      const out = await callOnce(model, k, system, text, !!opts.json);
      const problem = opts.validate?.(out);
      if (problem) throw new GeminiError(problem, 'validate');
      return out;
    } catch (e) {
      const ge = e instanceof GeminiError ? e : new GeminiError(String(e));
      if (ge.code === 'nokey') throw ge;
      if (ge.code === 'quota') {
        blocked.set(`${model}|${k}`, Date.now() + 15 * 60_000);
        curKey = (curKey + 1) % keyIdxs.length;
        opts.log?.(`[${model}] quota → switch`);
        lastErr = ge;
        continue;
      }
      if (ge.code === 'key') {
        deadKeys.add(k);
        lastErr = ge;
        if (keyIdxs.every((x) => deadKeys.has(x))) throw ge;
        continue;
      }
      if (ge.code === 'model') {
        badModels.add(model);
        lastErr = ge;
        continue;
      }
      lastErr = ge;
      const f = (failures.get(model) || 0) + 1;
      failures.set(model, f);
      if (f > maxRetries) {
        gaveUp.add(model);
        if (!models().some((m) => !gaveUp.has(m) && !badModels.has(m))) throw ge;
        continue;
      }
      opts.log?.(`[${model}] ${ge.message} — retry ${f}/${maxRetries}`);
      const end = Date.now() + delay;
      while (Date.now() < end) {
        if (opts.cancel?.cancelled) throw new GeminiError('cancelled', 'cancel');
        await sleep(300);
      }
    }
  }
}

const splitOut = (out: string) =>
  out
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** Biên tập/dịch danh sách dòng, đảm bảo 1 dòng vào = 1 dòng ra. */
/** Số từ tối đa mỗi lần gửi Gemini. */
export const MAX_WORDS = 4000;

const wordCount = (s: string) => {
  const latin = s.match(/[\p{L}\p{N}]+/gu)?.length || 0;
  const han = s.match(/[㐀-鿿]/g)?.length || 0; // chữ Hán: mỗi chữ ~ 1 từ
  return han ? latin + han : latin;
};

/** Chia các dòng thành k phần có số từ gần bằng nhau, k = ceil(tổng từ / max). */
export function splitEvenByWords(ids: number[], lines: string[], max: number): number[][] {
  const counts = ids.map((i) => wordCount(lines[i]));
  const total = counts.reduce((a, b) => a + b, 0);
  const parts = Math.max(1, Math.ceil(total / max));
  if (parts === 1) return [ids];
  const target = total / parts;
  const out: number[][] = [];
  let cur: number[] = [];
  let cum = 0;
  ids.forEach((id, k) => {
    cur.push(id);
    cum += counts[k];
    // cắt khi đã đạt mốc (phần thứ n * target), còn chừa đủ phần cho phần cuối
    if (out.length < parts - 1 && cum >= target * (out.length + 1)) {
      out.push(cur);
      cur = [];
    }
  });
  if (cur.length) out.push(cur);
  return out;
}

export async function processLines(
  system: string,
  lines: string[],
  opts: { cancel?: CancelToken; log?: (m: string) => void; onProgress?: (done: number, total: number) => void } = {},
): Promise<string[]> {
  const result = [...lines];
  const idx = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return result;
  let done = 0;
  const run = async (ids: number[]): Promise<void> => {
    const src = ids.map((i) => lines[i]);
    try {
      const out = await generate(system, src.join('\n'), {
        cancel: opts.cancel,
        log: opts.log,
        validate: (o) => {
          const got = splitOut(o);
          return got.length === src.length ? null : `Line mismatch (${got.length}/${src.length})`;
        },
      });
      splitOut(out).forEach((t, j) => (result[ids[j]] = t));
      done += ids.length;
      opts.onProgress?.(done, idx.length);
    } catch (e) {
      const ge = e as GeminiError;
      if (ge.code === 'cancel' || ge.code === 'quota' || ge.code === 'nokey' || ge.code === 'key') throw e;
      if (ids.length === 1) {
        done += 1;
        opts.onProgress?.(done, idx.length);
        return;
      }
      const mid = Math.floor(ids.length / 2);
      opts.log?.(`split ${ids.length} lines (${ge.message})`);
      await run(ids.slice(0, mid));
      await run(ids.slice(mid));
    }
  };
  // chương dài hơn MAX_WORDS từ -> chia ĐỀU thành nhiều phần (theo số từ, không cắt giữa đoạn)
  const chunks = splitEvenByWords(idx, lines, MAX_WORDS);
  if (chunks.length > 1) opts.log?.(`${chunks.length} parts`);
  for (const c of chunks) await run(c);
  return result;
}

// ---------------------------------------------------------------- kiểm tra câu sót
const EN_STOP = new Set(
  'the and you that was for are with his they this have from not but what all were when your can said there use each which she how their will other about out many then them these some her would make like him into time has look two more write see could people than first been who its now find long down day did get come made may part over said just know take into year good me my is it of to in be on at by an or we he i'.split(
    ' ',
  ),
);

/** Dòng còn chữ Hán, hoặc còn câu tiếng Anh (≥ 3 từ thông dụng tiếng Anh, không dấu tiếng Việt). */
export function leftoverKind(line: string): 'zh' | 'en' | null {
  if (/[㐀-䶿一-鿿豈-﫿]/.test(line)) return 'zh';
  const words = line.toLowerCase().match(/[a-z']+/g) || [];
  let hits = 0;
  for (const w of words) if (EN_STOP.has(w)) hits++;
  const viMarks = (line.match(/[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ]/gi) || []).length;
  if (hits >= 3 && hits >= words.length * 0.3) return 'en';
  if (hits >= 2 && viMarks === 0 && words.length >= 4) return 'en';
  return null;
}

export const CHECK_PROMPT = `Bạn là biên tập viên truyện. Mỗi dòng đầu vào là một câu tiếng Việt còn sót chữ Trung Quốc hoặc câu/cụm tiếng Anh.
Nhiệm vụ: dịch phần còn sót sang tiếng Việt tự nhiên, phù hợp ngữ cảnh truyện, giữ nguyên phần tiếng Việt đã đúng, giữ văn phong Hán Việt và xưng hô.
Trả về JSON đúng dạng: {"lines": ["câu đã sửa 1", ...], "terms": [{"han": "chữ Hán gốc", "vi": "nghĩa tiếng Việt phù hợp nhất"}]}
- "lines" có đúng số phần tử và thứ tự như đầu vào.
- "terms" liệt kê từng cụm chữ Hán đã dịch (không liệt kê tiếng Anh).
Chỉ trả về JSON.`;

export function translatePrompt(target: 'en', glossary: string): string {
  return `You are a professional literary translator. Translate the Vietnamese web-novel text into natural, fluent English.
Rules:
- Exactly one output line for each input line, same order. Never merge or split lines. No notes or comments.
- Keep the author's tone. Dialogue stays in double quotes.
- Character, place and sect names: use the glossary (Hanyu Pinyin without tone marks). Names not in the glossary: convert Sino-Vietnamese names to Pinyin without tone marks when you can, otherwise keep them.
- The first line is a chapter heading "Chương X: Title" -> write "Chapter X: Title".
${glossary ? `Glossary (Vietnamese = English):\n${glossary}` : ''}`.trim() + (target === 'en' ? '' : '');
}
