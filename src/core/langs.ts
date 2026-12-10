/**
 * Ngôn ngữ đọc: tiếng Việt (bản biên tập) hoặc một ngôn ngữ khác do người dùng chọn — Gemini dịch từ bản biên tập tiếng Việt,
 * chỉ lưu trên máy (`tr:<mã>`). name: tên tiếng Anh dùng trong prompt; native: tên hiển thị; tts: mã giọng đọc của máy;
 * pinyin: tên riêng viết bằng Pinyin (ngôn ngữ chữ Latinh).
 */
export interface ReadLang {
  code: string;
  name: string;
  native: string;
  tts: string;
  pinyin: boolean;
}

export const READ_LANGS: ReadLang[] = [
  { code: 'vi', name: 'Vietnamese', native: 'Tiếng Việt', tts: 'vi-VN', pinyin: false },
  { code: 'en', name: 'English', native: 'English', tts: 'en-US', pinyin: true },
  { code: 'es', name: 'Spanish', native: 'Español', tts: 'es-ES', pinyin: true },
  { code: 'pt', name: 'Brazilian Portuguese', native: 'Português', tts: 'pt-BR', pinyin: true },
  { code: 'fr', name: 'French', native: 'Français', tts: 'fr-FR', pinyin: true },
  { code: 'de', name: 'German', native: 'Deutsch', tts: 'de-DE', pinyin: true },
  { code: 'it', name: 'Italian', native: 'Italiano', tts: 'it-IT', pinyin: true },
  { code: 'ru', name: 'Russian', native: 'Русский', tts: 'ru-RU', pinyin: false },
  { code: 'id', name: 'Indonesian', native: 'Bahasa Indonesia', tts: 'id-ID', pinyin: true },
  { code: 'th', name: 'Thai', native: 'ไทย', tts: 'th-TH', pinyin: false },
  { code: 'ja', name: 'Japanese', native: '日本語', tts: 'ja-JP', pinyin: false },
  { code: 'ko', name: 'Korean', native: '한국어', tts: 'ko-KR', pinyin: false },
];

export const langInfo = (code: string): ReadLang => READ_LANGS.find((l) => l.code === code) || READ_LANGS[0];
