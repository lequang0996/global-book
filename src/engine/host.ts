/**
 * Hàm của code Android cho bộ chạy script (QuickJS, như vBook): mạng, chờ, WebView, mã hoá GBK, ghi log.
 * Mọi hàm đều chạy đồng bộ (luồng của bộ chạy chờ kết quả), nên chuỗi Promise của adapter xong ngay trong một lần gọi.
 */
interface Host {
  http(req: string): string;
  sleep(ms: number): void;
  page(req: string): string;
  gbk(s: string): string;
  log(s: string): void;
  done(id: number, res: string): void;
}
export const host = (globalThis as any).__host as Host;
