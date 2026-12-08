import { computed } from '@preact/signals';
import { settings } from '../core/settings';
import { vi } from './vi';
import { en } from './en';

export type Key = keyof typeof vi;
const tables = { vi, en } as const;

export const lang = computed(() => settings.value.uiLang || 'vi');

export function t(key: Key, params?: Record<string, string | number>): string {
  const table = tables[lang.value] as Record<string, string>;
  let s = table[key] ?? (vi as Record<string, string>)[key] ?? key;
  if (params) for (const [k, v] of Object.entries(params)) s = s.split(`{${k}}`).join(String(v));
  return s;
}
