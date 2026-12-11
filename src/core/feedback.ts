/**
 * Góp ý: gửi qua máy chủ Apps Script (action `feedback`), Apps Script gửi email đến chủ ứng dụng
 * (địa chỉ nhận chỉ nằm ở Apps Script: Script Property FEEDBACK_EMAIL hoặc tài khoản chạy script, không có trong app).
 * Tối đa 3000 từ, 3 ảnh (thu nhỏ còn cạnh dài ≤ 1600px, JPEG). Báo cáo nội dung AI (`Report.tsx`) dùng chung kênh này, kind 'report'.
 */
import { remote } from "./remote";
import { APP_VERSION } from "./env";
import { settings } from "./settings";
import { isNative } from "./platform";

export const FEEDBACK_MAX_WORDS = 3000;
export const FEEDBACK_MAX_IMAGES = 3;

export const countWords = (s: string) =>
  s.trim() ? s.trim().split(/\s+/).length : 0;

export interface FeedbackImage {
  name: string;
  /** data URL JPEG đã thu nhỏ */
  url: string;
}

/** Thu nhỏ ảnh người dùng chọn: cạnh dài ≤ 1600px, JPEG 0.82. */
export async function shrinkImage(file: File): Promise<FeedbackImage> {
  const src = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error("IMAGE"));
      i.src = src;
    });
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return {
      name: file.name.replace(/\.[^.]+$/, "") + ".jpg",
      url: c.toDataURL("image/jpeg", 0.82),
    };
  } finally {
    URL.revokeObjectURL(src);
  }
}

function deviceId(): string {
  let id = localStorage.getItem("gb:dev");
  if (!id) {
    id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem("gb:dev", id);
  }
  return id;
}

export async function sendFeedback(
  text: string,
  contact: string,
  images: FeedbackImage[],
  kind: "feedback" | "report" = "feedback",
): Promise<void> {
  const s = settings.value;
  await remote.feedback({
    kind,
    text: text.trim(),
    contact: contact.trim(),
    dev: deviceId(),
    meta: `v${APP_VERSION} · ${isNative ? "Android" : "Web"} · ${s.tier} · ${s.uiLang || ""} · ${navigator.userAgent.slice(0, 160)}`,
    images: images
      .slice(0, FEEDBACK_MAX_IMAGES)
      .map((i) => ({ name: i.name, data: i.url.split(",")[1] || "" })),
  });
}
