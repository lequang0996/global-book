/**
 * Quy trình biên tập một chương (mọi bản biên tập / bản dịch chỉ lưu trên máy người dùng, không gửi lên Drive):
 *  1. Đã có bản biên tập trên máy -> dùng luôn.
 *  2. Chưa có: nguyên văn -> xoá rác -> convert (truyện Trung) -> Gemini biên tập
 *     -> cụm từ thay thế + cụm ngoại lệ + viết hoa đầu câu
 *     -> Gemini kiểm tra câu sót tiếng Anh/Trung, dịch lại, thêm chữ Hán mới vào "cụm từ thay thế"
 *     -> chuẩn hoá dòng đầu "Chương X: Tiêu đề" -> lưu trên máy.
 * Đọc bằng ngôn ngữ khác tiếng Việt: lấy bản tiếng Việt ở trên rồi Gemini dịch sang ngôn ngữ đó.
 */
import { appConfig, appendLocal, type ReplaceEntry } from './config';
import { getText, putText, putChapters, listNames, type Chapter, type Story } from './db';
import { hachimiLines } from './mt/hachimi';
import { mtReady } from './resources';
import { dictStore } from './qt/dict';
import { convertChapter, ensureSource, touchStory } from './library';
import { PostProcessor, JunkCleaner, capitalizeSentences, fixCase, namesPattern, type NamesMatcher } from './postprocess';
import { langInfo } from './langs';
import { TRANSLATE_MODELS, untranslated, generate, processLines, leftoverKind, truncation, CHECK_PROMPT, translatePrompt, type CancelToken } from './gemini';
import { remote } from './remote';
import { ensureHeading, normalizeHeading, formatHeading, parseHeading, chapterNumberInt } from './text';

export type Log = (m: string) => void;

function heading(story: Story, ch: Chapter): string {
  return formatHeading(ch.number, story.lang === 'zh' ? ch.viTitle || ch.title : ch.title);
}

/** Lấy bản biên tập có sẵn trên máy. Không gọi Gemini. */
export async function findEdited(story: Story, ch: Chapter, _log: Log = () => {}): Promise<string[] | null> {
  const local = await getText(story.id, ch.idx, 'edit');
  if (local && local.length) return ch.number ? checkHeading(local, local[0], ch) : local; // bản cũ trên máy có thể còn dòng tiêu đề lặp
  return null;
}

export async function saveEdited(story: Story, ch: Chapter, lines: string[]) {
  const fixed = ensureHeading(lines, ch.number, story.lang === 'zh' ? ch.viTitle || ch.title : ch.title);
  await putText(story.id, ch.idx, 'edit', fixed);
  // bản dịch ngôn ngữ khác của chương này không còn khớp -> xoá để dịch lại
  if (!ch.edited) {
    ch.edited = true;
    ch.error = '';
    await putChapters([ch]);
    await touchStory(story, { editedCount: (story.editedCount || 0) + 1 });
  }
  return fixed;
}

/** Biên tập một chương (đủ quy trình). */
export async function editChapter(story: Story, ch: Chapter, cancel: CancelToken, log: Log, onProgress?: (p: number) => void, force = false): Promise<string[]> {
  if (!force) {
    const found = await findEdited(story, ch, log);
    if (found) return found;
  }
  const cfg = appConfig.value;
  onProgress?.(0.05);
  const src = await ensureSource(story, ch, true, false, !force); // tự biên tập nền: xếp sau thao tác của người dùng
  let lines: string[];
  let names: NamesMatcher | null = null; // tên riêng (Names + tên riêng của truyện) có trong chương, giữ chữ hoa
  let zhBody: string[] = []; // nguyên văn đã xoá rác (truyện Trung), đầu vào của HachimiMT
  if (story.lang === 'zh') {
    log('Convert…');
    const conv = await convertChapter(story, ch);
    lines = conv.map((r) => r.text);
    zhBody = conv.slice(1).map((r) => r.src);
    names = namesPattern(conv.flatMap((r) => r.tokens.filter((k) => k.kind === 'name' || k.kind === 'story').map((k) => r.text.slice(k.os, k.oe))));
  } else {
    const body = new JunkCleaner(cfg).apply(src);
    lines = [heading(story, ch), ...body];
  }
  if (!lines.some((l) => l.trim())) throw new Error('EMPTY_CHAPTER');
  onProgress?.(0.15);
  if (story.lang === 'zh') {
    // truyện Trung: biên tập trên máy bằng HachimiMT (không Gemini, không cần API key); tiêu đề lấy từ bản convert
    if (!mtReady.value) throw Object.assign(new Error('MT_MISSING'), { code: 'nomt' });
    log(`HachimiMT ✎ ${lines.length}`);
    const body = await hachimiLines(zhBody, await dictStore.storyNames(story.id), (p) => onProgress?.(0.15 + 0.8 * p));
    if (cancel.cancelled) throw Object.assign(new Error('cancel'), { code: 'cancel' });
    let edited = new PostProcessor(cfg).applyLines([lines[0], ...body]);
    edited = checkHeading(edited, lines[0], ch);
    const fixed = await saveEdited(story, ch, edited);
    onProgress?.(1);
    return fixed;
  }
  log(`Gemini ✎ ${lines.length}`);
  // gửi bản convert nguyên vẹn cho Gemini
  let edited = await processLines(cfg.prompt, lines, {
    cancel,
    log,
    onProgress: (d, t) => onProgress?.(0.15 + 0.65 * (d / t)),
    check: truncation, // từng phần: Gemini bỏ dở giữa chừng -> thử lại
  });
  // áp tu_cum_thay_the (giữ nguyên các cụm trong cum_ngoai_le)
  edited = new PostProcessor(cfg).applyLines(edited);
  // chính tả viết hoa (chỉ truyện Trung: có danh sách tên riêng để giữ chữ hoa)
  const caseFix = (ls: string[]) => (story.lang === 'zh' ? ls.map((l) => fixCase(l, names)) : ls);
  edited = caseFix(edited);
  onProgress?.(0.82);
  edited = caseFix(await fixLeftovers(edited, cancel, log));
  // soát lần cuối cả chương: bị cắt cụt thì không lưu (chương bị bỏ qua, thử lại sau)
  const cut = truncation(lines, edited);
  if (cut) throw new Error(cut);
  edited = checkHeading(edited, lines[0], ch);
  onProgress?.(0.95);
  const fixed = await saveEdited(story, ch, edited);
  onProgress?.(1);
  return fixed;
}

/**
 * Kiểm tra sau biên tập: dòng đầu phải là tiêu đề "Chương X: Tên". Gemini làm mất tiêu đề -> chèn lại tiêu đề
 * của bản convert (đã chuẩn hoá ở bước convert); tiêu đề sai định dạng -> chuẩn hoá lại.
 */
export function checkHeading(edited: string[], convertHead: string, ch: Chapter): string[] {
  const out = edited.filter((l, i) => i > 0 || l.trim());
  if (!ch.number) return out.length ? out : [convertHead];
  const h = parseHeading(out[0] || '');
  if (!h) out.unshift(convertHead); // mất tiêu đề
  else if (String(h.num) === String(chapterNumberInt(ch.number) ?? ch.number)) out[0] = normalizeHeading(out[0]);
  else out[0] = convertHead; // sai số chương
  // nguồn lặp lại tiêu đề ở đầu nội dung ("Chương 539" rồi "Chương thứ 539"): bỏ dòng lặp
  // (so tên không phân biệt hoa thường: fixCase có thể viết thường dòng lặp "Chương 1: đứa trẻ…")
  const h2 = out.length > 1 ? parseHeading(out[1]) : null;
  if (h2 && String(h2.num) === String(parseHeading(out[0])?.num) && (!h2.title || out[0].toLowerCase().endsWith(h2.title.toLowerCase())))
    out.splice(1, 1);
  return out;
}

/** Bước kiểm tra: còn câu tiếng Anh / chữ Hán -> Gemini dịch lại; chữ Hán mới -> thêm vào cụm từ thay thế. */
export async function fixLeftovers(lines: string[], cancel: CancelToken, log: Log): Promise<string[]> {
  const bad = lines.map((l, i) => (leftoverKind(l) ? i : -1)).filter((i) => i >= 0);
  if (!bad.length) return lines;
  log(`Check: ${bad.length}`);
  const out = [...lines];
  try {
    const raw = await generate(CHECK_PROMPT, JSON.stringify({ lines: bad.map((i) => lines[i]) }), {
      json: true,
      cancel,
      log,
      models: TRANSLATE_MODELS, // soát lỗi chỉ dùng 3.5 flash-lite → 3.1 flash-lite
      validate: (o) => {
        try {
          const j = JSON.parse(o);
          return Array.isArray(j.lines) && j.lines.length === bad.length ? null : 'bad json';
        } catch {
          return 'bad json';
        }
      },
    });
    const j = JSON.parse(raw) as { lines: string[]; terms?: { han: string; vi: string }[] };
    const pp = new PostProcessor(appConfig.value);
    bad.forEach((i, k) => {
      const t = String(j.lines[k] || '').trim();
      if (t) out[i] = capitalizeSentences(pp.apply(t));
    });
    const terms = (j.terms || []).filter((t) => t && /[㐀-鿿]/.test(t.han || '') && t.vi && !/[㐀-鿿]/.test(t.vi));
    if (terms.length) {
      const entries: ReplaceEntry[] = terms.map((t) => ({ kind: 'han_catchall', han: t.han.trim(), replace: t.vi.trim(), enabled: true }));
      await appendLocal('tu_cum_thay_the.json', entries);
      if (remote.available()) {
        remote.configAppend('tu_cum_thay_the.json', entries).catch((e) => log(`Drive cfg: ${e.message}`));
      }
      log(`+${entries.length} 汉→vi`);
    }
  } catch (e) {
    if ((e as any).code === 'cancel') throw e;
    log(`Check: ${(e as Error).message}`);
  }
  return out;
}

/** Bản dịch để đọc bằng ngôn ngữ khác tiếng Việt (chỉ lưu trên máy). */
export async function translateChapter(
  story: Story,
  ch: Chapter,
  lang: string,
  cancel: CancelToken,
  log: Log,
  onProgress?: (p: number) => void,
): Promise<string[]> {
  const kind = `tr:${lang}` as const;
  const have = await getText(story.id, ch.idx, kind);
  if (have && have.length) return have;
  // đã có bản biên tập (trên máy / Drive): cả vòng tiến độ dành cho bước dịch; chưa có thì biên tập trước (nửa đầu)
  const had = await findEdited(story, ch, log);
  const vi = had || (await editChapter(story, ch, cancel, log, (p) => onProgress?.(p * 0.5)));
  const base = had ? 0 : 0.5;
  const names = await listNames(story.id);
  const info = langInfo(lang);
  const glossary = names
    .filter((n) => n.vi && n.pinyin && info.pinyin)
    .slice(0, 300)
    .map((n) => `${n.vi} = ${n.pinyin}`)
    .join('\n');
  log(`Gemini → ${info.name}`);
  const out = await processLines(translatePrompt(info, glossary), vi, {
    models: TRANSLATE_MODELS,
    check: lang === 'vi' ? undefined : untranslated,
    cancel,
    log,
    onProgress: (d, t) => onProgress?.(base + (1 - base) * (d / t)),
  });
  if (lang === 'en') out[0] = out[0].replace(/^Chương\s*(\d+)\s*[:：]?\s*/i, 'Chapter $1: ').replace(/:\s*$/, '');
  await putText(story.id, ch.idx, kind, out);
  onProgress?.(1);
  return out;
}
