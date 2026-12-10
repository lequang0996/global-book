/**
 * Gemini: biên tập, kiểm tra câu sót (Anh/Trung), dịch sang ngôn ngữ khác.
 *
 * Nguồn key:
 *  - Người dùng nhập API key ở Cài đặt (mỗi project Google Cloud một key) -> gọi thẳng Gemini API,
 *    tự xoay vòng key khi hết quota. Không có key -> báo lỗi 'nokey' (ứng dụng không có key mặc định).
 * Lỗi: hết quota -> key tiếp theo, hết mọi key -> model tiếp theo (MODEL_ORDER); lỗi khác -> thử lại tối đa 3 lần (5, 10, 15 giây);
 * lệch số dòng cũng tính là lỗi; hết 3 lượt thử lại -> bỏ qua chương (hôm sau / người khác thử lại).
 */
import { appConfig } from './config';
import { settings } from './settings';
import { HttpError, httpText } from './http';
import { sleep } from './platform';

const API = 'https://generativelanguage.googleapis.com/v1beta/models/';
// truyện (đánh nhau, chết chóc, tu tiên…) hay bị bộ lọc an toàn chặn nhầm khi chỉ biên tập câu chữ -> tắt bộ lọc có thể chỉnh
const SAFETY = [
  'HARM_CATEGORY_HARASSMENT',
  'HARM_CATEGORY_HATE_SPEECH',
  'HARM_CATEGORY_SEXUALLY_EXPLICIT',
  'HARM_CATEGORY_DANGEROUS_CONTENT',
  'HARM_CATEGORY_CIVIC_INTEGRITY',
].map((category) => ({ category, threshold: 'OFF' }));
const SAFETY_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY', 'OTHER']);

export class GeminiError extends Error {
  /** quota: chặn cặp model|key trong bao lâu (ms); busy: model đang quá tải. */
  blockMs?: number;
  constructor(message: string, public code: 'quota' | 'key' | 'model' | 'busy' | 'safety' | 'other' | 'cancel' | 'nokey' | 'validate' = 'other') {
    super(message);
  }
}

export interface CancelToken {
  cancelled: boolean;
}

/** Thứ tự model cố định: hết quota mọi key của model trước mới chuyển sang model sau. */
export const MODEL_ORDER = ['gemini-3.6-flash', 'gemini-3-flash-preview', 'gemini-4-hydrogen', 'gemini-3.8-flash'];
/** Dịch từ bản biên tập tiếng Việt sang ngôn ngữ khác: chỉ 2 model Flash Lite, theo thứ tự. */
export const TRANSLATE_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];

const blocked = new Map<string, number>(); // `${model}|${keyIdx}` -> hết hạn chặn
const deadKeys = new Set<number>();
let curKey = 0;
let keysSig = '';

/**
 * Thời gian chặn một cặp model|key sau lỗi 429: hết hạn mức theo ngày -> đến lúc reset (0h giờ Thái Bình Dương);
 * giới hạn theo phút -> theo RetryInfo của Google (mặc định 60 giây).
 */
function quotaBlockMs(err: any): number {
  const details: any[] = Array.isArray(err?.details) ? err.details : [];
  const daily = details.some((d) => (d?.violations || []).some((v: any) => /PerDay/i.test(String(v?.quotaId || ''))));
  if (daily) {
    const now = new Date();
    const reset = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 8); // 0h PST = 8h UTC
    return (reset > now.getTime() ? reset : reset + 86_400_000) - now.getTime();
  }
  const retry = details.find((d) => /RetryInfo/.test(String(d?.['@type'] || '')))?.retryDelay;
  const sec = parseFloat(String(retry || ''));
  return (Number.isFinite(sec) && sec > 0 ? sec + 2 : 60) * 1000;
}

async function callOnce(model: string, keys: string[], keyIdx: number, system: string, text: string, json: boolean): Promise<string> {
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
    const key = keys[keyIdx];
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
        if (e.status === 429 || status === 'RESOURCE_EXHAUSTED' || /quota/i.test(msg)) {
          const ge = new GeminiError(msg, 'quota');
          ge.blockMs = quotaBlockMs(err);
          throw ge;
        }
        // model đang quá tải (503 UNAVAILABLE / 500): sang model khác, không tốn lượt thử lại
        if (e.status === 503 || e.status === 500 || status === 'UNAVAILABLE') throw new GeminiError(msg, 'busy');
        if (e.status === 404 || (e.status === 400 && /model/i.test(msg) && /not.*found/i.test(msg))) throw new GeminiError(msg, 'model');
        if (e.status === 401 || e.status === 403 || /api key not valid/i.test(msg)) throw new GeminiError(msg, 'key');
        throw new GeminiError(`HTTP ${e.status}: ${msg}`);
      }
      throw new GeminiError(String((e as Error).message || e));
    }
    data = JSON.parse(raw);
  }
  if (data?.promptFeedback?.blockReason) throw new GeminiError(`Blocked: ${data.promptFeedback.blockReason}`, 'safety');
  const c0 = data?.candidates?.[0];
  if (!c0) throw new GeminiError('Empty response');
  const out = ((c0.content?.parts || []) as any[]).filter((p) => !p.thought).map((p) => p.text || '').join('');
  if (!out.trim())
    throw new GeminiError(`Empty (finishReason=${c0.finishReason})`, SAFETY_REASONS.has(c0.finishReason) ? 'safety' : 'other');
  if (c0.finishReason === 'MAX_TOKENS') throw new GeminiError('MAX_TOKENS');
  return out;
}

/** Thời gian chờ trước mỗi lần thử lại khi lỗi (không phải hết quota): tối đa 3 lần. */
const RETRY_DELAYS = [5000, 10000, 15000];
/** Lượt thử lại dùng chung cho cả một chương (mọi phần): mỗi người tối đa 3 lần. */
export interface RetryBudget {
  used: number;
}
export const newRetryBudget = (): RetryBudget => ({ used: 0 });

function waitCancellable(ms: number, cancel?: CancelToken) {
  return (async () => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (cancel?.cancelled) throw new GeminiError('cancelled', 'cancel');
      await sleep(300);
    }
  })();
}

/**
 * Gọi Gemini có xoay key/model + thử lại. validate trả về chuỗi lỗi nếu đầu ra không hợp lệ.
 * - Model theo thứ tự MODEL_ORDER. Với mỗi model: hết quota một key -> chuyển key tiếp theo; hết quota mọi key -> model tiếp theo.
 * - Key sai -> bỏ key đó. Model không tồn tại -> model tiếp theo.
 * - Lỗi khác (mạng, lệch số dòng…) -> thử lại tối đa 3 lần, chờ 5, 10, 15 giây; vẫn lỗi thì báo lỗi
 *   (cả chương bị bỏ qua).
 */
export async function generate(
  system: string,
  text: string,
  opts: { validate?: (out: string) => string | null; json?: boolean; cancel?: CancelToken; log?: (m: string) => void; retry?: RetryBudget; models?: string[] } = {},
): Promise<string> {
  const ORDER = opts.models || MODEL_ORDER;
  const keys = settings.value.geminiKeys.filter((k) => k.trim());
  if (!keys.length) throw new GeminiError('NO_KEY', 'nokey');
  const sig = keys.join('\n');
  if (sig !== keysSig) {
    // danh sách key đổi -> chỉ số cũ không còn đúng
    keysSig = sig;
    deadKeys.clear();
    blocked.clear();
    curKey = 0;
  }
  const budget = opts.retry || newRetryBudget();
  let lastErr: GeminiError | null = null;
  const refused = new Set<string>(); // model từ chối nội dung này (bộ lọc an toàn): không thử lại model đó
  // mọi cặp model|key đang bị chặn tạm (giới hạn theo phút, model quá tải): chờ rồi thử lại, tối đa 3 vòng
  for (let round = 0; round < 3; round++) {
  for (const model of ORDER) {
    if (refused.has(model)) continue;
    let tried = 0; // số key đã thử với model này (không tính lần thử lại)
    while (tried < keys.length) {
      if (opts.cancel?.cancelled) throw new GeminiError('cancelled', 'cancel');
      const k = curKey % keys.length;
      if (deadKeys.has(k) || (blocked.get(`${model}|${k}`) || 0) > Date.now()) {
        curKey = (k + 1) % keys.length;
        tried++;
        continue;
      }
      try {
        const out = await callOnce(model, keys, k, system, text, !!opts.json);
        const problem = opts.validate?.(out);
        if (problem) throw new GeminiError(problem, 'validate');
        return out;
      } catch (e) {
        const ge = e instanceof GeminiError ? e : new GeminiError(String(e));
        lastErr = ge;
        if (ge.code === 'nokey' || ge.code === 'cancel') throw ge;
        if (ge.code === 'busy') {
          for (let i = 0; i < keys.length; i++) blocked.set(`${model}|${i}`, Date.now() + 60_000);
          opts.log?.(`[${model}] quá tải → model tiếp theo`);
          break;
        }
        if (ge.code === 'quota') {
          blocked.set(`${model}|${k}`, Date.now() + (ge.blockMs ?? 60_000));
          opts.log?.(`[${model}] key ${k + 1}: quota → key tiếp theo`);
          curKey = (k + 1) % keys.length;
          tried++;
          continue;
        }
        if (ge.code === 'key') {
          deadKeys.add(k);
          if (keys.every((_, i) => deadKeys.has(i))) throw ge;
          curKey = (k + 1) % keys.length;
          tried++;
          continue;
        }
        if (ge.code === 'model') {
          opts.log?.(`[${model}] không dùng được → model tiếp theo`);
          break;
        }
        if (ge.code === 'safety') {
          // model này từ chối nội dung chương: sang model khác, không tốn lượt thử lại
          refused.add(model);
          opts.log?.(`[${model}] bộ lọc an toàn từ chối → model tiếp theo`);
          if (ORDER.every((m) => refused.has(m))) throw ge;
          break;
        }
        if (budget.used >= RETRY_DELAYS.length) throw ge;
        const d = RETRY_DELAYS[budget.used++];
        opts.log?.(`[${model}] ${ge.message} — thử lại ${budget.used}/${RETRY_DELAYS.length} sau ${d / 1000}s`);
        await waitCancellable(d, opts.cancel);
      }
    }
    if (tried >= keys.length) opts.log?.(`[${model}] hết quota mọi key → model tiếp theo`);
  }
    // cặp sớm nhất được mở lại trong vòng 2 phút -> chờ rồi thử lại; không thì báo hết hạn mức
    const now = Date.now();
    let soonest = Infinity;
    for (const model of ORDER.filter((m) => !refused.has(m)))
      for (let i = 0; i < keys.length; i++) if (!deadKeys.has(i)) soonest = Math.min(soonest, Math.max(now, blocked.get(`${model}|${i}`) || 0));
    if (soonest - now > 120_000 || ORDER.every((m) => refused.has(m))) break;
    opts.log?.(`chờ ${Math.ceil((soonest - now) / 1000)}s rồi thử lại`);
    await waitCancellable(soonest - now, opts.cancel);
  }
  if (refused.size && lastErr?.code !== 'quota' && lastErr?.code !== 'key') lastErr = new GeminiError('safety', 'safety');
  throw lastErr && !['model', 'busy'].includes(lastErr.code) ? lastErr : new GeminiError('All keys/models exhausted', 'quota');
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
/** Số từ tối thiểu mỗi phần khi chia chương dài. */
export const MIN_WORDS = 1500;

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
  // mỗi phần ít nhất MIN_WORDS từ: phần quá ngắn (do đoạn dài làm lệch mốc) gộp vào phần bên cạnh
  const words = (part: number[]) => part.reduce((a, id) => a + counts[ids.indexOf(id)], 0);
  for (let k = out.length - 1; k >= 0 && out.length > 1; k--) {
    if (words(out[k]) >= MIN_WORDS) continue;
    if (k > 0) out[k - 1] = [...out[k - 1], ...out[k]];
    else out[1] = [...out[0], ...out[1]];
    out.splice(k, 1);
  }
  return out;
}

/**
 * Biên tập/dịch danh sách dòng, 1 dòng vào = 1 dòng ra. Chương dài được chia thành nhiều phần; kết quả mỗi phần ghi lại
 * đúng vị trí dòng gốc nên ghép lại thành một chương hoàn chỉnh như ban đầu.
 * Lỗi (mạng, lệch số dòng…) dùng chung tối đa 3 lần thử lại cho cả chương; hết lượt thì báo lỗi, chương được bỏ qua
 * (không lưu nửa vời), người khác hoặc hôm sau sẽ thử lại.
 */
export async function processLines(
  system: string,
  lines: string[],
  opts: {
    cancel?: CancelToken;
    log?: (m: string) => void;
    onProgress?: (done: number, total: number) => void;
    models?: string[];
    /** kiểm tra thêm đầu ra (vd. bản dịch còn tiếng Việt) -> chuỗi lỗi để thử lại */
    check?: (src: string[], got: string[]) => string | null;
  } = {},
): Promise<string[]> {
  const result = [...lines];
  const idx = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return result;
  const retry = newRetryBudget();
  // chương dài hơn MAX_WORDS từ -> chia ĐỀU thành nhiều phần (theo số từ, không cắt giữa đoạn, mỗi phần ≥ MIN_WORDS)
  const chunks = splitEvenByWords(idx, lines, MAX_WORDS);
  if (chunks.length > 1) opts.log?.(`${chunks.length} parts`);
  let done = 0;
  for (const ids of chunks) {
    const src = ids.map((i) => lines[i]);
    const out = await generate(system, src.join('\n'), {
      cancel: opts.cancel,
      log: opts.log,
      models: opts.models,
      retry,
      validate: (o) => {
        const got = splitOut(o);
        if (got.length !== src.length) return `Line mismatch (${got.length}/${src.length})`;
        return opts.check?.(src, got) ?? null;
      },
    });
    splitOut(out).forEach((t, j) => (result[ids[j]] = t));
    done += ids.length;
    opts.onProgress?.(done, idx.length);
  }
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

const VI_ONLY = /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
/** Bản dịch sang ngôn ngữ khác mà còn nhiều dòng tiếng Việt (model trả lại nguyên văn) -> lỗi để thử lại. */
export function untranslated(src: string[], got: string[]): string | null {
  const lines = got.map((g, i) => [g.trim(), (src[i] || '').trim()] as const).filter(([, s]) => s.length > 1);
  if (!lines.length) return null;
  const bad = lines.filter(([g, s]) => g === s || VI_ONLY.test(g)).length;
  return bad / lines.length > 0.2 ? `Untranslated output (${bad}/${lines.length} lines still Vietnamese)` : null;
}

export function translatePrompt(lang: { name: string; native: string; pinyin: boolean }, glossary: string): string {
  const names = lang.pinyin
    ? '- Character, place and sect names: use the glossary (Hanyu Pinyin without tone marks). Names not in the glossary: convert Sino-Vietnamese names to Pinyin without tone marks when you can, otherwise keep them.'
    : `- Character, place and sect names: write them the way ${lang.name} translations of Chinese novels normally do (native script or standard transliteration), consistently.`;
  return `You are a professional literary translator. Translate the Vietnamese web-novel text into natural, fluent ${lang.name} (${lang.native}).
TARGET LANGUAGE: ${lang.name} (${lang.native}). Every output line must be written in ${lang.name}, not in English${lang.name === 'English' ? '' : ' (unless the target is English)'} and not in Vietnamese.
Rules:
- Exactly one output line for each input line, same order. Never merge or split lines. No notes or comments.
- Keep the author's tone. Dialogue stays in quotes.
${names}
- The first line is a chapter heading "Chương X: <title>": write the ${lang.name} word for "Chapter", the same number X, a colon, then the title TRANSLATED into ${lang.name} (never leave the title in Vietnamese).
${glossary ? `Glossary (Vietnamese = Pinyin):\n${glossary}` : ''}`.trim();
}
