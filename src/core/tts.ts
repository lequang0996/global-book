/**
 * Đọc truyện bằng giọng nói (TTS của máy: Android TextToSpeech / Web Speech). Đọc từng câu, tô sáng câu đang đọc.
 *
 * Android: vòng đọc chạy trong code Android (`TtsPlayer.java` qua plugin ReaderAudio, giống các app đọc truyện như vBook):
 * JS gửi các câu của chương + nạp sẵn vài chương kế (`setQueue`), phần Android tự đọc từng câu, tự sang chương, giữ quyền
 * phát âm thanh + MediaSession + dịch vụ nền, nên HyperOS/MIUI không đóng băng app khi nghe nền. JS chỉ nhận sự kiện để tô sáng.
 * Web: vòng đọc JS (Web Speech qua plugin text-to-speech). Có hẹn giờ tắt (theo phút hoặc hết chương).
 */
import { signal, effect } from '@preact/signals';
import { type PluginListenerHandle } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { settings, isPro } from './settings';
import { langInfo } from './langs';
import { isNative, ReaderAudioRaw } from './platform';

/** Giọng của máy đã chọn (-1 = mặc định). Giao diện tiếng Việt luôn dùng giọng mặc định của máy (ngoài các giọng mới). */
const devVoice = () => (settings.value.uiLang === 'vi' ? -1 : settings.value.ttsVoice);

export interface Seg {
  line: number;
  start: number;
  end: number;
  text: string;
}
export interface TtsChapter {
  key: string;
  lines: string[];
  title: string;
}
export interface SpeakOpts {
  title: string;
  /** chương sau chương `fromKey` (mặc định: chương đang đọc) */
  next?: (fromKey?: string) => Promise<TtsChapter | null>;
  /** chương đúng khoá (key "truyện|idx|bản"): JS bị dừng rồi chạy lại, Android đã tự sang chương khác */
  at?: (key: string) => Promise<TtsChapter | null>;
  /** truyện đang nghe: thứ tự chương + bản, để Android tự nạp chương kế từ file */
  book?: { storyId: string; tab: string; order: number[] };
  prev?: () => Promise<TtsChapter | null>;
}

interface NativeChapter {
  key: string;
  title: string;
  texts: string[];
  lines: number[];
}
interface NativeOpts {
  lang: string;
  rate: number;
  pitch: number;
  voice: number;
  autoNext: boolean;
  text: string;
  aiVoice?: string;
  aiSteps?: number;
}
interface NativeState {
  active: boolean;
  playing: boolean;
  key: string;
  pos: number;
  line: number;
}
export interface ReaderAudioPlugin {
  play(o: NativeChapter & NativeOpts & { start: number }): Promise<void>;
  setOptions(o: NativeOpts): Promise<void>;
  setQueue(o: { chapters: NativeChapter[] }): Promise<void>;
  setBook(o: { storyId: string; tab: string; order: number[] }): Promise<void>;
  storeChapter(o: { storyId: string; idx: number; tab: string; chapter: NativeChapter }): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  seek(o: { pos: number }): Promise<void>;
  stop(): Promise<void>;
  setSleep(o: { at: number; chapter: boolean }): Promise<void>;
  state(): Promise<NativeState>;
  /** dịch vụ nền khi đang tải / biên tập */
  work(o: { on: boolean; owner?: string; title?: string; text?: string }): Promise<void>;
  keepAlive(o: { on: boolean }): Promise<void>;
  log(o: { msg: string }): Promise<void>;
  openBatterySettings(): Promise<{ ok: boolean; xiaomi: boolean }>;
  deviceInfo(): Promise<{ manufacturer: string; xiaomi: boolean }>;
  addListener(ev: string, fn: (d: any) => void): Promise<PluginListenerHandle>;
}
export const ReaderAudio = ReaderAudioRaw as ReaderAudioPlugin;
/** Android: vòng đọc ở code Android */
const NATIVE = isNative;
/** số chương nạp sẵn cho phần Android (đọc tiếp khi JS bị hệ thống tạm dừng) */
/** Đang đọc chương A thì nạp sẵn 2 chương tiếp theo; mỗi lần sang chương nạp bù (liên tục). */
const AHEAD = 2;
/**
 * Đo trên Redmi (HyperOS): tắt màn hình ~2 phút là JS bị dừng hẳn, không nạp bù được. Nên JS (khi còn chạy) ghi sẵn
 * STORE_AHEAD chương kế ra file, Android tự nạp bù 2 chương kế từ file (TtsPlayer.fillFromFiles); mỗi lần JS còn chạy
 * khi sang chương thì ghi thêm cho đủ.
 */
const STORE_AHEAD = 30;
let storedTail = ''; // khoá chương cuối cùng đã ghi ra file
let storedCount = 0; // số chương đã ghi phía sau chương đang đọc
let storeBusy = 0;
/** Ghi log nghe vào logcat của Android (thẻ GbTts) để đo khi tắt màn hình (không phụ thuộc console của WebView). */
const tlog = (msg: string) => {
  if (NATIVE) void ReaderAudio.log({ msg: `js ${msg}` }).catch(() => {});
};

export const ttsState = signal<'stopped' | 'playing' | 'paused'>('stopped');
export const ttsSeg = signal<{ key: string; line: number; start: number; end: number } | null>(null);
/** Tăng mỗi khi TTS tự chuyển chương (giao diện theo dõi để mở đúng chương). */
export const ttsChapter = signal<{ key: string; n: number } | null>(null);
/** Hẹn giờ: thời điểm hết giờ (ms) hoặc 'chapter' = đã hết giờ, dừng khi đọc xong chương hiện tại. */
export const sleepTimer = signal<number | 'chapter' | null>(null);

let segs: Seg[] = [];
let pos = 0;
let key = '';
let token = 0;
let lang = 'vi-VN';
let opts: SpeakOpts = { title: '' };
let bgOn = false;
let listening = false;
/** Android: các chương đã nạp sẵn cho TtsPlayer (nối tiếp chương đang đọc, theo thứ tự) */
let ahead: TtsChapter[] = [];
let aheadBusy = 0;
/** lúc bắt đầu đọc câu hiện tại (phát hiện câu bị kẹt: giọng đọc bị app khác ngắt mà không báo xong) */
let segAt = 0;

export function splitSegments(lines: string[]): Seg[] {
  const out: Seg[] = [];
  lines.forEach((l, li) => {
    const re = /[^.!?…。！？]+[.!?…。！？]*["”’」』)]*\s*/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(l))) {
      const t = m[0].trim();
      if (t && /[\p{L}\p{N}]/u.test(t)) out.push({ line: li, start: m.index, end: m.index + m[0].trimEnd().length, text: t });
      if (m[0].length === 0) re.lastIndex++;
    }
  });
  return out;
}

export async function voices() {
  try {
    return (await TextToSpeech.getSupportedVoices()).voices;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- Android: TtsPlayer
const notifText = () => (settings.value.uiLang === 'en' ? 'Global Book · listening' : 'Global Book · đang nghe truyện');
function nativeOpts(): NativeOpts {
  const st = settings.value;
  // giọng AI chỉ đọc tiếng Việt, chỉ gói Pro
  const aiVoice = isPro() && st.uiLang === 'vi' && st.ttsAi && /^vi/i.test(lang) ? st.ttsAi : ''; // giọng mới chỉ ở giao diện tiếng Việt
  return { lang, rate: st.ttsRate, pitch: st.ttsPitch, voice: devVoice(), autoNext: !!st.ttsAutoNext, text: notifText(), aiVoice, aiSteps: st.ttsAiSteps || 4 };
}
const toNative = (ch: { key: string; title: string }, ss: Seg[]): NativeChapter => ({
  key: ch.key,
  title: ch.title,
  texts: ss.map((x) => x.text),
  lines: ss.map((x) => x.line),
});

function setSegFromPos() {
  const sg = segs[pos];
  if (!sg) return;
  ttsSeg.value = { key, line: sg.line, start: sg.start, end: sg.end };
  segAt = Date.now();
  remember();
}

/** nạp sẵn AHEAD chương sau chương đang đọc cho phần Android */
async function fillAhead() {
  if (!NATIVE || !settings.value.ttsAutoNext || !opts.next) return;
  const my = ++aheadBusy;
  const list: TtsChapter[] = [];
  let from = key;
  const t0 = Date.now();
  tlog(`fill start from=${from} had=${ahead.map((c) => c.key).join(',')}`);
  for (let i = 0; i < AHEAD; i++) {
    const ch = ahead[i] ?? (await opts.next(from).catch((e) => (tlog(`fill next error ${String(e).slice(0, 120)}`), null)));
    if (my !== aheadBusy || ttsState.value === 'stopped') return tlog(`fill dropped (busy=${my !== aheadBusy} state=${ttsState.value})`);
    if (!ch || !ch.lines.length) break;
    list.push(ch);
    from = ch.key;
  }
  ahead = list;
  tlog(`fill done ${Date.now() - t0}ms -> ${list.map((c) => c.key).join(',') || 'none'}`);
  void ReaderAudio.setQueue({ chapters: list.map((c) => toNative(c, splitSegments(c.lines))) }).catch(() => {});
}

const keyParts = (k: string) => {
  const p = k.split('|');
  return { storyId: p[0], idx: Number(p[1]), tab: p[2] || '' };
};
function storeFile(ch: TtsChapter) {
  const { storyId, idx, tab } = keyParts(ch.key);
  if (!storyId || !Number.isFinite(idx)) return Promise.resolve();
  return ReaderAudio.storeChapter({ storyId, idx, tab, chapter: toNative(ch, splitSegments(ch.lines)) }).catch(() => {});
}
/** Ghi file cho đủ STORE_AHEAD chương sau chương đang đọc (chạy nền khi JS còn chạy). */
async function storeAhead(reset = false) {
  if (!NATIVE || !opts.book || !opts.next || !settings.value.ttsAutoNext) return;
  const my = ++storeBusy;
  if (reset || !storedTail) {
    storedTail = key;
    storedCount = 0;
  }
  const t0 = Date.now();
  let n = 0;
  while (storedCount < STORE_AHEAD) {
    const ch = await opts.next(storedTail).catch(() => null);
    if (my !== storeBusy || ttsState.value === 'stopped') return;
    if (!ch || !ch.lines.length) break;
    await storeFile(ch);
    storedTail = ch.key;
    storedCount++;
    n++;
  }
  if (n) tlog(`stored ${n} files in ${Date.now() - t0}ms, tail=${storedTail}`);
}

function ensureListener() {
  if (listening || !NATIVE) return;
  listening = true;
  const on = (ev: string, fn: (d: any) => void) => void ReaderAudio.addListener(ev, fn).catch(() => {});
  on('seg', (d: { key: string; pos: number }) => {
    if (ttsState.value === 'stopped' || d.key !== key) return;
    pos = d.pos;
    setSegFromPos();
  });
  on('chapter', (d: { key: string }) => {
    tlog(`event chapter ${d.key} state=${ttsState.value}`);
    if (ttsState.value === 'stopped') return;
    const i = ahead.findIndex((c) => c.key === d.key);
    storedCount = Math.max(0, storedCount - 1);
    if (i < 0) {
      // JS bị dừng một lúc, Android đã tự sang chương (nạp từ file): lấy lại đúng chương đang đọc rồi nạp tiếp
      void opts.at?.(d.key).then((ch) => {
        if (!ch || ttsState.value === 'stopped') return;
        key = ch.key;
        segs = splitSegments(ch.lines);
        pos = 0;
        ahead = [];
        opts = { ...opts, title: ch.title };
        ttsChapter.value = { key, n: (ttsChapter.value?.n || 0) + 1 };
        setSegFromPos();
        void fillAhead();
        void storeAhead();
      });
      return;
    }
    const ch = ahead[i];
    ahead = ahead.slice(i + 1);
    key = ch.key;
    segs = splitSegments(ch.lines);
    pos = 0;
    opts = { ...opts, title: ch.title };
    ttsChapter.value = { key, n: (ttsChapter.value?.n || 0) + 1 };
    setSegFromPos();
    void fillAhead();
    void storeAhead();
  });
  on('needNext', () => {
    tlog(`event needNext state=${ttsState.value}`);
    // phần Android đọc hết chương mà chưa có chương kế: lấy rồi đọc
    if (ttsState.value === 'playing') void jump(opts.next);
  });
  on('state', (d: { playing: boolean; active: boolean }) => {
    if (!d.active) {
      if (ttsState.value !== 'stopped') stopLocal();
    } else ttsState.value = d.playing ? 'playing' : 'paused';
  });
  on('sleep', () => {
    sleepTimer.value = 'chapter';
  });
  on('end', (d: { reason: string }) => {
    tlog(`event end ${d.reason}`);
    if (d.reason === 'sleep') sleepTimer.value = null;
    stopLocal();
  });
  on('control', (d: { cmd: string }) => {
    if (d.cmd === 'next') void jump(opts.next);
    else if (d.cmd === 'prev') void jump(opts.prev);
  });
  on('error', () => stopLocal());
}

/** phát `segs` từ `pos` bằng phần Android */
function nativePlay() {
  ensureListener();
  bgOn = true;
  ttsState.value = 'playing';
  setSegFromPos();
  void ReaderAudio.play({ ...toNative({ key, title: opts.title }, segs), ...nativeOpts(), start: pos }).catch(() => stopLocal());
  syncSleep();
  if (opts.book) void ReaderAudio.setBook(opts.book).catch(() => {});
  void fillAhead().then(() => storeAhead(true));
}

function syncSleep() {
  if (!NATIVE || !bgOn) return;
  const s = sleepTimer.value;
  void ReaderAudio.setSleep({ at: typeof s === 'number' ? s : 0, chapter: s === 'chapter' }).catch(() => {});
}

/** dừng phía JS (phần Android đã dừng hoặc sẽ được gọi dừng) */
function stopLocal() {
  token++;
  aheadBusy++;
  storeBusy++;
  storedTail = '';
  storedCount = 0;
  ahead = [];
  bgOn = false;
  ttsState.value = 'stopped';
  ttsSeg.value = null;
}

// ---------------------------------------------------------------- vòng đọc
function sleepDue(): boolean {
  const s = sleepTimer.value;
  return typeof s === 'number' && Date.now() >= s;
}

async function loop(my: number) {
  for (;;) {
    while (my === token && pos < segs.length) {
      // hết giờ hẹn: đọc nốt chương đang nghe rồi mới dừng
      if (sleepDue()) sleepTimer.value = 'chapter';
      const s = segs[pos];
      ttsSeg.value = { key, line: s.line, start: s.start, end: s.end };
      segAt = Date.now();
      remember(); // nhớ câu đang đọc ngay (app bị tắt / bị đóng khi đang nghe thì mở lại nghe tiếp từ đây)
      try {
        const st = settings.value;
        await TextToSpeech.speak({
          text: s.text,
          lang,
          rate: st.ttsRate,
          pitch: st.ttsPitch,
          volume: 1,
          ...(devVoice() >= 0 ? { voice: devVoice() } : {}),
          category: 'playback',
        });
      } catch {
        if (my !== token) return;
      }
      if (my !== token) return;
      pos++;
    }
    if (my !== token) return;
    // hết chương
    if (sleepTimer.value === 'chapter') {
      sleepTimer.value = null;
      stop();
      return;
    }
    const nx = settings.value.ttsAutoNext && opts.next ? await opts.next().catch(() => null) : null;
    if (my !== token) return;
    if (!nx || !nx.lines.length) {
      stop();
      return;
    }
    load(nx);
  }
}

function load(ch: TtsChapter) {
  key = ch.key;
  segs = splitSegments(ch.lines);
  pos = 0;
  opts = { ...opts, title: ch.title };
  ttsChapter.value = { key, n: (ttsChapter.value?.n || 0) + 1 };
}

async function jump(fn?: () => Promise<TtsChapter | null>) {
  if (!fn) return;
  const ch = await fn().catch(() => null);
  if (!ch) return;
  token++;
  load(ch);
  if (NATIVE) {
    ahead = [];
    nativePlay();
    return;
  }
  void TextToSpeech.stop().catch(() => {});
  ttsState.value = 'playing';
  void loop(token);
}

/** Bắt đầu đọc `lines` từ dòng startLine. opts.next cung cấp chương sau để tự đọc tiếp (kể cả khi ở nền). */
/** language: mã ngôn ngữ đọc (vi, en, es…) */
export function speak(k: string, lines: string[], startLine: number, language: string, o: SpeakOpts) {
  token++;
  key = k;
  lang = langInfo(language).tts;
  segs = splitSegments(lines);
  pos = Math.max(0, segs.findIndex((s) => s.line >= startLine));
  opts = o;
  if (NATIVE) {
    ahead = [];
    nativePlay();
    return;
  }
  void TextToSpeech.stop().catch(() => {});
  ttsState.value = 'playing';
  void loop(token);
}

/** Nhảy d câu (âm = lùi), giữ trạng thái đang đọc / tạm dừng. */
export function skip(d: number) {
  if (ttsState.value === 'stopped' || !segs.length) return;
  pos = Math.max(0, Math.min(segs.length - 1, pos + d));
  const s = segs[pos];
  ttsSeg.value = { key, line: s.line, start: s.start, end: s.end };
  if (NATIVE) {
    void ReaderAudio.seek({ pos }).catch(() => {});
    return;
  }
  if (ttsState.value === 'playing') {
    token++;
    void TextToSpeech.stop().catch(() => {});
    void loop(token);
  }
}

/** Sang chương trước/sau ngay trong TTS (giao diện mở theo qua ttsChapter). */
export function skipChapter(d: 1 | -1) {
  void jump(d > 0 ? opts.next : opts.prev);
}

/** Tiến độ trong chương hiện tại (0..1) theo câu đang đọc. */
export function progress(): number {
  return segs.length ? Math.min(1, pos / segs.length) : 0;
}

export function pause() {
  if (ttsState.value !== 'playing') return;
  token++;
  ttsState.value = 'paused';
  if (NATIVE) {
    void ReaderAudio.pause().catch(() => {});
    return;
  }
  void TextToSpeech.stop().catch(() => {});
}

export function resume() {
  if (ttsState.value !== 'paused') return;
  ttsState.value = 'playing';
  if (NATIVE) {
    void ReaderAudio.resume().catch(() => {});
    return;
  }
  void loop(++token);
}

export function stop() {
  const was = bgOn;
  stopLocal();
  if (NATIVE) {
    if (was) void ReaderAudio.stop().catch(() => {});
    return;
  }
  void TextToSpeech.stop().catch(() => {});
}

/** Hẹn giờ tắt: số phút, 'chapter' (hết chương hiện tại) hoặc null (tắt hẹn giờ). */
export function setSleep(v: number | 'chapter' | null) {
  sleepTimer.value = typeof v === 'number' ? Date.now() + v * 60_000 : v;
  syncSleep();
}

/** Đổi tốc độ / giọng trong Cài đặt khi đang nghe (Android: áp từ câu sau). */
export function applySettings() {
  if (NATIVE && bgOn) void ReaderAudio.setOptions(nativeOpts()).catch(() => {});
}

export async function preview(text: string, language: string) {
  stop();
  const st = settings.value;
  await TextToSpeech.speak({
    text,
    lang: langInfo(language).tts,
    rate: st.ttsRate,
    pitch: st.ttsPitch,
    ...(devVoice() >= 0 ? { voice: devVoice() } : {}),
  }).catch(() => {});
}

// quay lại app mà câu đang đọc đã quá lâu không xong (giọng đọc bị app khác chiếm âm thanh, bị hệ thống ngắt) -> đọc lại từ câu đó
// Android: hỏi phần Android câu đang đọc để tô sáng đúng chỗ
if (typeof document !== 'undefined')
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || ttsState.value === 'stopped') return;
    if (NATIVE) {
      void ReaderAudio.state()
        .then((st) => {
          if (!st.active) return stopLocal();
          ttsState.value = st.playing ? 'playing' : 'paused';
          if (st.key === key && segs[st.pos]) {
            pos = st.pos;
            setSegFromPos();
          }
        })
        .catch(() => {});
      return;
    }
    if (ttsState.value !== 'playing' || !segs[pos]) return;
    const rate = Math.max(0.3, settings.value.ttsRate || 1);
    const limit = (segs[pos].text.length * 250) / rate + 20_000;
    if (Date.now() - segAt < limit) return;
    token++;
    void TextToSpeech.stop().catch(() => {});
    void loop(token);
  });

// ---------------------------------------------------------------- nhớ chỗ đang nghe (tắt rồi bật lại thì đọc tiếp)
const RESUME_KEY = 'gb.ttsResume';
/** Lưu câu đang đọc (storyId|idx + dòng). */
export function remember() {
  const seg = ttsSeg.value;
  if (!seg || ttsState.value === 'stopped') return;
  const [sid, sidx] = seg.key.split('|');
  try {
    localStorage.setItem(RESUME_KEY, JSON.stringify({ k: `${sid}|${sidx}`, line: seg.line }));
  } catch {
    /* bỏ qua */
  }
}
export function resumeLine(storyId: string, idx: number): number | null {
  try {
    const v = JSON.parse(localStorage.getItem(RESUME_KEY) || 'null');
    return v && v.k === `${storyId}|${idx}` && typeof v.line === 'number' ? v.line : null;
  } catch {
    return null;
  }
}
/** Nút tắt (✕) của bong bóng / trình phát: nhớ chỗ rồi dừng. */
export function close() {
  remember();
  stop();
}

// đổi tốc độ / cao độ / giọng / tự sang chương trong Cài đặt khi đang nghe: báo phần Android
if (NATIVE)
  effect(() => {
    const st = settings.value;
    void [st.ttsRate, st.ttsPitch, st.ttsVoice, st.ttsAutoNext, st.uiLang];
    applySettings();
  });
