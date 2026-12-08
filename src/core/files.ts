/** Lưu / chia sẻ một file do app tạo ra: trên Android ghi vào bộ nhớ đệm rồi mở bảng Chia sẻ, trên web tải về. */
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { isNative } from './platform';
import { bytesToBase64 } from './epubWrite';

export async function saveFile(name: string, data: string | Uint8Array, mime: string, dialogTitle: string): Promise<void> {
  if (isNative) {
    const r =
      typeof data === 'string'
        ? await Filesystem.writeFile({ path: name, data, directory: Directory.Cache, encoding: Encoding.UTF8 })
        : await Filesystem.writeFile({ path: name, data: bytesToBase64(data), directory: Directory.Cache });
    await Share.share({ title: name, url: r.uri, dialogTitle });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Thời điểm dạng yyyymmdd_hhmmss cho tên file. */
export function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
