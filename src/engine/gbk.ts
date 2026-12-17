/** Thay cho src/core/web/gbk.ts: mã hoá GBK bằng code Android. */
import { host } from './host';
export const gbkEncode = (s: string) => host.gbk(s);
