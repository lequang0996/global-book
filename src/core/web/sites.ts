/**
 * Bộ lấy dữ liệu cho từng trang nguồn đọc online. Luồng giống nhau cho mọi trang (danh sách -> chi tiết -> mục lục -> chương),
 * nhưng HTML mỗi trang khác nhau nên mỗi trang (tên miền) có một bộ đọc riêng, giống plugin vBook.
 * Thêm trang mới: viết một SiteAdapter (vd. sto9Site.ts, shuba69Site.ts, twkanSite.ts, ixdzsSite.ts, sto55Site.ts, xbanxiaSite.ts, piaotiaSite.ts, lwxsSite.ts, kanunu8Site.ts, shubaowSite.ts) rồi thêm vào ADAPTERS.
 */
import type { BookInfo, TocItem } from '../sto9';
import { sto9Site } from './sto9Site';
import { shuba69Site } from './shuba69Site';
import { twkanSite } from './twkanSite';
import { ixdzsSite, ixdzs8Site } from './ixdzsSite';
import { sto55Site } from './sto55Site';
import { xbanxiaSite } from './xbanxiaSite';
import { piaotiaSite } from './piaotiaSite';
import { lwxsSite } from './lwxsSite';
import { kanunu8Site } from './kanunu8Site';
import { shubaowSite } from './shubaowSite';

export interface SiteTab {
  title: string;
  input: string;
}
export interface SiteItem {
  name: string;
  link: string;
  cover: string;
  author?: string;
  latest?: string;
}
export interface SiteDetail {
  name: string;
  url: string;
  author: string;
  cover: string;
  intro: string;
  category: string;
  status: string;
  updated: string;
  /** số chương (0 = không rõ) */
  chapters: number;
}
export interface SiteAdapter {
  id: string;
  /** tên hiện trên huy hiệu truyện */
  label: string;
  match(url: string): boolean;
  /** khoảng chờ giữa hai chương khi tải cả truyện [min, max] ms, chọn ngẫu nhiên mỗi lần; mặc định 1 chương/giây.
   *  Trang có Cloudflare đặt chậm hơn (tải dồn dập thì bị bắt xác minh). */
  dlDelay?: [number, number];
  /** trang không có tìm kiếm dùng được: ẩn ô tìm kiếm */
  noSearch?: boolean;
  // duyệt
  tabs(): Promise<SiteTab[]>;
  genres(): Promise<SiteTab[]>;
  list(input: string, page: number): Promise<{ items: SiteItem[]; next: string }>;
  search(query: string, page: number): Promise<{ items: SiteItem[]; next: string }>;
  detail(url: string): Promise<SiteDetail>;
  // truyện trong thư viện
  /** id truyện nếu link là trang truyện / mục lục / chương của trang này */
  bookId(url: string): string | null;
  book(url: string): Promise<BookInfo>;
  toc(bookUrl: string): Promise<TocItem[]>;
  intro(bookUrl: string): Promise<string>;
  /** interactive: người dùng đang mở chương này (được hiện trang xác minh); mặc định là việc chạy nền */
  chapter(url: string, title: string, strip: (l: string) => boolean, interactive?: boolean): Promise<string[]>;
}

const ADAPTERS: SiteAdapter[] = [sto9Site, shuba69Site, twkanSite, ixdzsSite, ixdzs8Site, sto55Site, xbanxiaSite, piaotiaSite, lwxsSite, kanunu8Site, shubaowSite];

/** Bộ lấy dữ liệu cho link (trang chủ hay trang truyện) này, nếu app hỗ trợ trang đó. */
export const siteFor = (url: string) => ADAPTERS.find((a) => a.match(url.trim()));

/** Khoá duy nhất của một truyện online ("sto9:123"), null nếu link không phải truyện của trang được hỗ trợ. */
export function webBookKey(url: string): string | null {
  const s = siteFor(url);
  const id = s?.bookId(url);
  return s && id ? `${s.id}:${id}` : null;
}
