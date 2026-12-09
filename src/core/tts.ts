/**
 * Đọc truyện bằng giọng nói (TTS của máy: Android TextToSpeech / Web Speech). Đọc từng câu, tô sáng câu đang đọc.
 *
 * Nghe nền: trên Android bật dịch vụ nền ReaderAudio (foreground service + thông báo điều khiển) để tiếp tục đọc
 * khi tắt màn hình / chuyển ứng dụng. Việc sang chương sau do chính module này làm (không chờ giao diện vẽ lại),
 * nên vẫn chạy khi ứng dụng ở nền. Có hẹn giờ tắt (theo phút hoặc hết chương).
 */
import { signal } from '@preact/signals';
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { settings, isPro } from './settings';
import * as piper from './piper';
import { isNative } from './platform';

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
  next?: () => Promise<TtsChapter | null>;
  prev?: () => Promise<TtsChapter | null>;
}

interface ReaderAudioPlugin {
  start(o: { title: string; text: string; playing: boolean }): Promise<void>;
  update(o: { title: string; text: string; playing: boolean }): Promise<void>;
  stop(): Promise<void>;
  addListener(ev: 'control', fn: (d: { cmd: string }) => void): Promise<PluginListenerHandle>;
}
const ReaderAudio = registerPlugin<ReaderAudioPlugin>('ReaderAudio');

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
/** Câu kế tiếp đã tạo sẵn bằng Piper trong lúc đang đọc câu hiện tại. */
let pre: { key: string; pos: number; p: Promise<{ audio: Float32Array; rate: number }> } | null = null;

function halt() {
  void TextToSpeech.stop().catch(() => {});
  piper.stopAudio();
}

const plang = (): 'vi' | 'en' => (lang.startsWith('en') ? 'en' : 'vi');
/** Dùng giọng Piper: đã chọn trong Cài đặt, gói Pro, giọng của ngôn ngữ đang đọc đã tải về. */
export function usingPiper(language: 'vi' | 'en' = plang()): boolean {
  return settings.value.ttsVoice === piper.PIPER_VOICE_ID && isPro() && !!piper.piperReady.value[piper.PIPER_VOICES[language]];
}
function piperAt(i: number) {
  if (pre && pre.key === key && pre.pos === i) return pre.p;
  const p = piper.synth(plang(), segs[i].text, settings.value.ttsRate);
  p.catch(() => {});
  return p;
}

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

// ---------------------------------------------------------------- dịch vụ nền (Android)
function ensureListener() {
  if (listening || !isNative) return;
  listening = true;
  void ReaderAudio.addListener('control', ({ cmd }) => {
    if (cmd === 'pause') pause();
    else if (cmd === 'play') resume();
    else if (cmd === 'stop') stop();
    else if (cmd === 'next') void jump(opts.next);
    else if (cmd === 'prev') void jump(opts.prev);
  }).catch(() => {});
}

function bg(playing: boolean) {
  if (!isNative) return;
  ensureListener();
  const o = { title: opts.title, text: settings.value.uiLang === 'en' ? 'Global Book · listening' : 'Global Book · đang nghe truyện', playing };
  const p = bgOn ? ReaderAudio.update(o) : ReaderAudio.start(o);
  bgOn = true;
  void p.catch(() => {});
}
function bgStop() {
  if (!isNative || !bgOn) return;
  bgOn = false;
  void ReaderAudio.stop().catch(() => {});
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
      try {
        const st = settings.value;
        if (usingPiper()) {
          const a = await piperAt(pos);
          if (my !== token) return;
          pre = pos + 1 < segs.length ? { key, pos: pos + 1, p: piperAt(pos + 1) } : null;
          await piper.play(a.audio, a.rate);
        } else {
          await TextToSpeech.speak({
            text: s.text,
            lang,
            rate: st.ttsRate,
            pitch: st.ttsPitch,
            volume: 1,
            ...(st.ttsVoice >= 0 ? { voice: st.ttsVoice } : {}),
            category: 'playback',
          });
        }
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
  if (bgOn) bg(true);
}

async function jump(fn?: () => Promise<TtsChapter | null>) {
  if (!fn) return;
  const ch = await fn().catch(() => null);
  if (!ch) return;
  token++;
  halt();
  load(ch);
  ttsState.value = 'playing';
  void loop(token);
}

/** Bắt đầu đọc `lines` từ dòng startLine. opts.next cung cấp chương sau để tự đọc tiếp (kể cả khi ở nền). */
export function speak(k: string, lines: string[], startLine: number, language: 'vi' | 'en', o: SpeakOpts) {
  token++;
  halt();
  key = k;
  lang = language === 'en' ? 'en-US' : 'vi-VN';
  segs = splitSegments(lines);
  pos = Math.max(0, segs.findIndex((s) => s.line >= startLine));
  opts = o;
  ttsState.value = 'playing';
  bg(true);
  void loop(token);
}

/** Nhảy d câu (âm = lùi), giữ trạng thái đang đọc / tạm dừng. */
export function skip(d: number) {
  if (ttsState.value === 'stopped' || !segs.length) return;
  pos = Math.max(0, Math.min(segs.length - 1, pos + d));
  const s = segs[pos];
  ttsSeg.value = { key, line: s.line, start: s.start, end: s.end };
  if (ttsState.value === 'playing') {
    token++;
    halt();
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
  halt();
  ttsState.value = 'paused';
  bg(false);
}

export function resume() {
  if (ttsState.value !== 'paused') return;
  ttsState.value = 'playing';
  bg(true);
  void loop(++token);
}

export function stop() {
  token++;
  halt();
  ttsState.value = 'stopped';
  ttsSeg.value = null;
  bgStop();
}

/** Hẹn giờ tắt: số phút, 'chapter' (hết chương hiện tại) hoặc null (tắt hẹn giờ). */
export function setSleep(v: number | 'chapter' | null) {
  sleepTimer.value = typeof v === 'number' ? Date.now() + v * 60_000 : v;
}

export async function preview(text: string, language: 'vi' | 'en') {
  stop();
  const st = settings.value;
  if (usingPiper(language)) {
    try {
      const a = await piper.synth(language, text, st.ttsRate);
      await piper.play(a.audio, a.rate);
    } catch {
      /* bỏ qua */
    }
    return;
  }
  await TextToSpeech.speak({
    text,
    lang: language === 'en' ? 'en-US' : 'vi-VN',
    rate: st.ttsRate,
    pitch: st.ttsPitch,
    ...(st.ttsVoice >= 0 ? { voice: st.ttsVoice } : {}),
  }).catch(() => {});
}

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
