/** Đọc truyện bằng giọng nói (TTS của máy: Android TextToSpeech / Web Speech). Đọc từng câu, tô sáng câu đang đọc. */
import { signal } from '@preact/signals';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { settings } from './settings';

export interface Seg {
  line: number;
  start: number;
  end: number;
  text: string;
}
export const ttsState = signal<'stopped' | 'playing' | 'paused'>('stopped');
export const ttsSeg = signal<{ key: string; line: number; start: number; end: number } | null>(null);

let segs: Seg[] = [];
let pos = 0;
let key = '';
let token = 0;
let onEnd: (() => void) | null = null;
let lang = 'vi-VN';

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

async function loop(my: number) {
  while (my === token && pos < segs.length) {
    const s = segs[pos];
    ttsSeg.value = { key, line: s.line, start: s.start, end: s.end };
    try {
      const st = settings.value;
      await TextToSpeech.speak({
        text: s.text,
        lang,
        rate: st.ttsRate,
        pitch: st.ttsPitch,
        volume: 1,
        ...(st.ttsVoice >= 0 ? { voice: st.ttsVoice } : {}),
        category: 'playback',
      });
    } catch {
      if (my !== token) return;
    }
    if (my !== token) return;
    pos++;
  }
  if (my === token && pos >= segs.length) {
    ttsState.value = 'stopped';
    ttsSeg.value = null;
    onEnd?.();
  }
}

/** Bắt đầu đọc `lines` từ dòng startLine. onFinish được gọi khi đọc hết (để tự sang chương sau). */
export function speak(k: string, lines: string[], startLine: number, language: 'vi' | 'en', onFinish: (() => void) | null) {
  token++;
  void TextToSpeech.stop().catch(() => {});
  key = k;
  lang = language === 'en' ? 'en-US' : 'vi-VN';
  segs = splitSegments(lines);
  pos = Math.max(0, segs.findIndex((s) => s.line >= startLine));
  onEnd = onFinish;
  ttsState.value = 'playing';
  void loop(token);
}

export function pause() {
  if (ttsState.value !== 'playing') return;
  token++;
  void TextToSpeech.stop().catch(() => {});
  ttsState.value = 'paused';
}

export function resume() {
  if (ttsState.value !== 'paused') return;
  ttsState.value = 'playing';
  void loop(++token);
}

export function stop() {
  token++;
  void TextToSpeech.stop().catch(() => {});
  ttsState.value = 'stopped';
  ttsSeg.value = null;
  onEnd = null;
}

export async function preview(text: string, language: 'vi' | 'en') {
  stop();
  const st = settings.value;
  await TextToSpeech.speak({
    text,
    lang: language === 'en' ? 'en-US' : 'vi-VN',
    rate: st.ttsRate,
    pitch: st.ttsPitch,
    ...(st.ttsVoice >= 0 ? { voice: st.ttsVoice } : {}),
  }).catch(() => {});
}
