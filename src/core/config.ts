/**
 * Cấu hình biên tập dùng chung, lưu trên Google Drive (thư mục config) và tải về khi mở app:
 *   config.json, regex_rules.json, tu_cum_thay_the.json, cum_ngoai_le.json, prompt_bien_tap.txt
 * Bản sao được lưu trong IndexedDB để dùng offline. Bản mặc định đi kèm app (src/assets/default-config)
 * chỉ dùng khi chưa tải được lần nào.
 */
import { signal } from '@preact/signals';
import { blobGet, blobSet } from './db';
import { DEFAULT_CHAPTER_PATTERNS, type ChapterPattern } from './text';
import defaultPrompt from '../assets/default-config/prompt_bien_tap.txt?raw';
import defaultMain from '../assets/default-config/config.json?raw';
import defaultRegex from '../assets/default-config/regex_rules.json?raw';
import defaultReplace from '../assets/default-config/tu_cum_thay_the.json?raw';
import defaultExceptions from '../assets/default-config/cum_ngoai_le.json?raw';

export interface JunkPattern {
  regex?: string;
  pattern?: string;
  replace?: string;
  flags?: string;
  note?: string;
  enabled?: boolean;
}
export interface ReplaceEntry {
  kind: 'word' | 'han_fix' | 'han_catchall' | 'bracket' | 'pronoun';
  find?: string;
  replace?: string;
  prefix?: string;
  han?: string;
  enabled?: boolean;
}
export interface ExceptionEntry {
  phrase: string;
  enabled?: boolean;
}
export interface GeminiCfg {
  model?: string;
  models?: string[];
  model_choices?: string[];
  temperature?: number;
  max_output_tokens?: number;
  thinking_budget?: number | null;
  max_retries?: number;
  retry_delay_seconds?: number;
  quota_cooldown_seconds?: number;
  request_timeout?: number;
}
export interface AppConfig {
  chapterPatterns: ChapterPattern[];
  junk: JunkPattern[]; // config.json junk.patterns + regex_rules.json
  stripLines: string[];
  replacements: ReplaceEntry[];
  exceptions: ExceptionEntry[];
  prompt: string;
  gemini: GeminiCfg;
  maxPhraseLen: number;
  useRules: boolean;
  toSimplified: boolean;
  version: string;
}

export const CONFIG_FILES = ['config.json', 'regex_rules.json', 'tu_cum_thay_the.json', 'cum_ngoai_le.json', 'prompt_bien_tap.txt'] as const;
export type ConfigFile = (typeof CONFIG_FILES)[number];

const DEFAULT: AppConfig = {
  chapterPatterns: DEFAULT_CHAPTER_PATTERNS,
  junk: [],
  stripLines: ['sto9', '思兔', '獲取最新章節', '获取最新章节', '請訪問', '请访问', '本章未完', '天才一秒記住', '天才一秒记住'],
  replacements: [],
  exceptions: [],
  prompt: defaultPrompt,
  gemini: { model: 'gemini-3.6-flash', models: ['gemini-3.6-flash'], temperature: 0.3, max_output_tokens: 32768, max_retries: 2, retry_delay_seconds: 10, request_timeout: 180 },
  maxPhraseLen: 20,
  useRules: true,
  toSimplified: true,
  version: 'default',
};

export const appConfig = signal<AppConfig>(DEFAULT);
const BUNDLED: Partial<Record<string, string>> = {
  'config.json': defaultMain,
  'regex_rules.json': defaultRegex,
  'tu_cum_thay_the.json': defaultReplace,
  'cum_ngoai_le.json': defaultExceptions,
  'prompt_bien_tap.txt': defaultPrompt,
};

function parseJson<T>(s: string | undefined | null, def: T): T {
  if (!s) return def;
  try {
    return JSON.parse(s.replace(/^﻿/, '')) as T;
  } catch {
    return def;
  }
}

/** Ghép các file thô thành AppConfig. */
export function buildConfig(files: Partial<Record<ConfigFile, string>>, version: string): AppConfig {
  const main = parseJson<Record<string, any>>(files['config.json'], {});
  const regexRules = parseJson<JunkPattern[]>(files['regex_rules.json'], []);
  const cs = main.chapter_split?.patterns as ChapterPattern[] | undefined;
  const tr = main.translate_raw || {};
  const g: GeminiCfg = { ...DEFAULT.gemini, ...(main.edit?.gemini || {}) };
  delete (g as any).api_keys; // không bao giờ giữ API key trong app
  return {
    chapterPatterns: cs && cs.length ? cs : DEFAULT.chapterPatterns,
    junk: withLocal([...((main.junk?.patterns as JunkPattern[]) || []), ...(Array.isArray(regexRules) ? regexRules : [])]),
    stripLines: (main.crawler?.strip_line_patterns as string[]) || DEFAULT.stripLines,
    replacements: parseJson<ReplaceEntry[]>(files['tu_cum_thay_the.json'], []),
    exceptions: parseJson<ExceptionEntry[]>(files['cum_ngoai_le.json'], []),
    prompt: (files['prompt_bien_tap.txt'] || '').trim() ? stripAdult(files['prompt_bien_tap.txt']!) : DEFAULT.prompt,
    gemini: g,
    maxPhraseLen: Number(tr.max_phrase_len) || 20,
    useRules: tr.use_rules !== false,
    toSimplified: tr.to_simplified !== false,
    version,
  };
}

/** Theo chính sách nội dung của Google Play: bỏ câu cho phép nội dung 18+ khỏi prompt. */
function stripAdult(p: string): string {
  return p.replace(/\s*\(bao gồm cả nội dung 18\+\)/gi, '').replace(/,?\s*kể cả nội dung 18\+/gi, '');
}

/**
 * Mẫu xoá rác riêng của máy này (bôi đen -> "Xoá rác" trong trình đọc): chỉ lưu trên máy, không gửi lên Drive.
 * Cấu hình trên Drive là bản gốc dùng chung; app áp dụng cả hai (chung + riêng).
 */
export const localJunk = signal<JunkPattern[]>([]);
let sharedJunk: JunkPattern[] = [];
function withLocal(shared: JunkPattern[]): JunkPattern[] {
  sharedJunk = shared;
  return [...shared, ...localJunk.value];
}

async function saveLocalJunk(list: JunkPattern[]) {
  localJunk.value = list;
  await blobSet('local:junk', JSON.stringify(list));
  appConfig.value = { ...appConfig.value, junk: [...sharedJunk, ...list] };
}

/** Thêm mẫu xoá rác riêng (bỏ qua nếu đã có). */
export async function addLocalJunk(p: JunkPattern) {
  if (localJunk.value.some((x) => x.pattern === p.pattern && (x.flags || '') === (p.flags || ''))) return;
  await saveLocalJunk([...localJunk.value, p]);
}

export async function removeLocalJunk(i: number) {
  await saveLocalJunk(localJunk.value.filter((_, j) => j !== i));
}

/**
 * Sửa chữ riêng của máy này (bôi đen ở tab Biên tập -> "Sửa"): thay đoạn chữ bằng chữ người dùng nhập, áp cho mọi chương
 * của bản biên tập khi hiển thị / nghe. Chỉ lưu trên máy (blob `local:fix`), không gửi lên Drive; xoá mục thì chữ cũ hiện lại.
 */
export interface LocalFix {
  from: string;
  to: string;
}
export const localFix = signal<LocalFix[]>([]);
async function saveLocalFix(list: LocalFix[]) {
  localFix.value = list;
  await blobSet('local:fix', JSON.stringify(list));
}
export async function addLocalFix(f: LocalFix) {
  const from = f.from.trim();
  if (!from || from === f.to.trim()) return;
  await saveLocalFix([...localFix.value.filter((x) => x.from !== from), { from, to: f.to.trim() }]);
}
export async function removeLocalFix(i: number) {
  await saveLocalFix(localFix.value.filter((_, j) => j !== i));
}
/** Áp các mục sửa riêng (cụm dài trước) cho các dòng của bản biên tập. */
export function applyLocalFix(lines: string[]): string[] {
  if (!localFix.value.length) return lines;
  const list = [...localFix.value].sort((a, b) => b.from.length - a.from.length);
  return lines.map((l) => list.reduce((s, f) => (s.includes(f.from) ? s.split(f.from).join(f.to) : s), l));
}

export async function loadCachedConfig(): Promise<void> {
  const lf = await blobGet('local:fix');
  localFix.value = parseJson<LocalFix[]>(typeof lf?.data === 'string' ? lf.data : '[]', []);
  const lj = await blobGet('local:junk');
  localJunk.value = parseJson<JunkPattern[]>(typeof lj?.data === 'string' ? lj.data : '[]', []);
  const files: Partial<Record<ConfigFile, string>> = { ...BUNDLED };
  let any = true;
  for (const f of CONFIG_FILES) {
    const b = await blobGet(`cfg:${f}`);
    if (b && typeof b.data === 'string') {
      files[f] = b.data;
      any = true;
    }
  }
  const ver = await blobGet('cfg:version');
  if (any) appConfig.value = buildConfig(files, String(ver?.data || 'cached'));
}

export async function saveConfigFiles(files: Partial<Record<ConfigFile, string>>, version: string): Promise<void> {
  for (const [k, v] of Object.entries(files)) if (typeof v === 'string') await blobSet(`cfg:${k}`, v);
  await blobSet('cfg:version', version);
  const merged: Partial<Record<ConfigFile, string>> = { ...BUNDLED };
  for (const f of CONFIG_FILES) {
    const b = await blobGet(`cfg:${f}`);
    if (b && typeof b.data === 'string') merged[f] = b.data;
  }
  appConfig.value = buildConfig(merged, version);
}

/** Thêm mục mới vào cấu hình trên máy ngay lập tức (đồng thời gửi lên Drive ở remote.ts). */
export async function appendLocal(file: 'tu_cum_thay_the.json' | 'regex_rules.json' | 'cum_ngoai_le.json', entries: object[]) {
  const b = await blobGet(`cfg:${file}`);
  const arr = parseJson<object[]>(typeof b?.data === 'string' ? b.data : BUNDLED[file] || '[]', []);
  const seen = new Set(arr.map((e) => JSON.stringify(keyOf(e))));
  for (const e of entries) if (!seen.has(JSON.stringify(keyOf(e)))) arr.push(e);
  await saveConfigFiles({ [file]: JSON.stringify(arr, null, 2) }, appConfig.value.version);
}

function keyOf(e: any) {
  return [e.kind, e.find, e.han, e.prefix, e.pattern, e.regex, e.phrase];
}
