/** Thay cho src/core/platform.ts trong bộ chạy script. */
import { host } from './host';

export const isNative = true;
export const platform = 'android';
export async function sleep(ms: number): Promise<void> {
  host.sleep(Math.max(0, Math.round(ms)));
}
export function uid(prefix = ''): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
