/**
 * Khung chung của một SiteAdapter: mỗi trang chỉ khai báo cách nhận id truyện, đọc danh sách, trang truyện, mục lục và chương;
 * các bước ghép (chi tiết, thêm vào thư viện, giới thiệu, kiểm tra link) giống nhau cho mọi trang và nằm ở đây.
 */
import type { BookInfo, TocItem } from '../sto9';
import type { SiteAdapter, SiteDetail, SiteItem, SiteTab } from './sites';
import { currentGroup, grouped } from './webpage';

export type Feed = { items: SiteItem[]; next: string };
export type BookMeta = Omit<SiteDetail, 'chapters'>;

export interface SiteSpec {
  id: string;
  host: RegExp;
  dlDelay?: [number, number];
  /** không có tìm kiếm (ẩn ô tìm kiếm) */
  noSearch?: boolean;
  /** id truyện từ link trang truyện / mục lục / chương */
  idOf(url: string): string | null;
  bookUrl(id: string): string;
  tabs?: SiteTab[];
  genres?: SiteTab[] | (() => Promise<SiteTab[]>);
  list(input: string, page: number): Promise<Feed>;
  search?(query: string, page: number): Promise<Feed>;
  /** trang truyện; ném lỗi NO_INFO nếu trang không phải trang truyện */
  bookDoc(id: string): Promise<Document>;
  info(doc: Document, id: string): BookMeta;
  /** mục lục; `book()` trả trang truyện (chỉ tải một lần, khi được gọi) cho trang có mục lục ngay trên trang truyện */
  toc(id: string, book: () => Promise<Document>): Promise<TocItem[]>;
  chapter(url: string, title: string, strip: (l: string) => boolean, interactive: boolean): Promise<string[]>;
}

export function makeSite(s: SiteSpec, extra: Partial<SiteAdapter> = {}): SiteAdapter {
  const need = (url: string) => {
    const id = s.idOf(url);
    if (!id) throw new Error('NO_BOOK');
    return id;
  };
  /** trang truyện tải một lần cho cả thông tin lẫn mục lục */
  const open = (id: string) => {
    let p: Promise<Document> | null = null;
    return () => (p ||= s.bookDoc(id));
  };
  const empty = async (): Promise<Feed> => ({ items: [], next: '' });
  return {
    id: s.id,
    label: s.id,
    match: (url) => s.host.test(url),
    dlDelay: s.dlDelay,
    noSearch: s.noSearch,
    tabs: async () => s.tabs || [],
    genres: async () => (typeof s.genres === 'function' ? s.genres() : s.genres || []),
    list: s.list,
    search: (q, page) => (s.search && q.trim() ? s.search(q.trim(), page) : empty()),
    async detail(url) {
      const id = need(url);
      const g = currentGroup(); // mục lục cũng thuộc nhóm của chi tiết (bỏ cùng khi mở truyện khác)
      const book = open(id);
      const d = s.info(await book(), id);
      const chapters = await grouped(g, () => s.toc(id, book)).then((x) => x.length).catch(() => 0);
      return { ...d, chapters };
    },
    bookId: (url) => (s.host.test(url.trim()) ? s.idOf(url) : null),
    async book(url): Promise<BookInfo> {
      const id = need(url);
      const book = open(id);
      const d = s.info(await book(), id);
      const toc = await s.toc(id, book);
      if (!toc.length) throw new Error('NO_TOC');
      return { id, url: d.url, title: d.name, author: d.author, cover: d.cover, intro: d.intro, toc, status: d.status };
    },
    async status(url) {
      const id = need(url);
      return s.info(await open(id)(), id).status || '';
    },
    toc(url) {
      const id = need(url);
      return s.toc(id, open(id));
    },
    async intro(url) {
      const id = need(url);
      return s.info(await s.bookDoc(id), id).intro;
    },
    chapter: (url, title, strip, interactive) => s.chapter(url, title, strip, !!interactive),
    ...extra,
  };
}
