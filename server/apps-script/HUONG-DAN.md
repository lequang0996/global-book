# Hướng dẫn cài đặt: Apps Script, keystore, GitHub Secrets, Play Console

## 1. Máy chủ trung gian Google Apps Script (giấu link Drive)

Ứng dụng **không chứa** link hay ID thư mục Drive nào. Chúng chỉ nằm trong Script Properties của Apps Script,
chạy bằng tài khoản Google của bạn. Ứng dụng chỉ biết địa chỉ Apps Script (đã được niêm phong lúc build).

1. Mở https://script.google.com → **New project** → đặt tên `Global Book Proxy`.
2. Xoá nội dung `Code.gs` mặc định, dán toàn bộ file `server/apps-script/Code.gs` vào, lưu lại.
3. **Project Settings** (bánh răng) → **Script Properties** → **Add script property**, thêm:

   | Property | Giá trị |
   |---|---|
   | `TOKEN` | giá trị `GB_PROXY_TOKEN` trong file `secrets.txt` (thư mục keystore) |
   | `DICT_FOLDER` | ID thư mục từ điển QT |
   | `NER_FOLDER` | ID thư mục NER (chứa `analyzer.zip`) |
   | `TRANSLATED_FOLDER` | ID thư mục `Translated` |
   | `CONFIG_FOLDER` | ID thư mục cấu hình |
   | `GEMINI_KEYS` | (tuỳ chọn) các Gemini API key, cách nhau bằng dấu phẩy. Nếu bỏ trống, script đọc `api_keys` trong `config.json` (không bao giờ gửi key cho ứng dụng). |

   ID thư mục là phần sau `/folders/` trong link Drive.
4. Chọn hàm `selfTest` → **Run** → cấp quyền (Drive, gọi URL bên ngoài). Nhật ký phải in ra số file từ điển/NER/cấu hình.
5. **Deploy → New deployment** → loại **Web app** → *Execute as*: **Me** → *Who has access*: **Anyone** → **Deploy**.
   Sao chép **Web app URL** (dạng `https://script.google.com/macros/s/.../exec`).
6. Khi sửa `Code.gs`: **Deploy → Manage deployments → Edit → Version: New version** để giữ nguyên URL.

### Chia sẻ thư mục
- **Từ điển** và **NER**: file cần ở chế độ *Bất kỳ ai có đường liên kết đều xem được* để ứng dụng tải trực tiếp
  (file lớn vượt giới hạn của Apps Script). Ứng dụng chỉ nhận ID từng file khi cần tải, không nhận ID thư mục.
- **Translated** và **Config**: nên chuyển về **Hạn chế** (chỉ bạn). Apps Script chạy bằng tài khoản của bạn nên vẫn đọc/ghi được.
  Vì các link này đã từng được chia sẻ công khai, nên tắt chia sẻ công khai để người khác không mở được.

## 2. Keystore ký ứng dụng

Keystore đã được tạo sẵn **ngoài repo** tại `C:\Users\admin\Desktop\github\global-book-keystore\`:

- `globalbook-release.jks`: keystore (PKCS12, RSA 4096, alias `globalbook`, hạn ~27 năm)
- `KEYSTORE_BASE64.txt`: keystore đã mã hoá base64 để dán vào GitHub Secret
- `secrets.txt`: mật khẩu, alias và token proxy

⚠️ Sao lưu cả thư mục này vào nơi an toàn (USB, trình quản lý mật khẩu). Mất keystore thì chỉ có thể yêu cầu
Google đặt lại khoá tải lên. **Không** commit thư mục này lên GitHub.

Khuyến nghị: bật **Play App Signing** (mặc định cho ứng dụng mới). Keystore trên là *khoá tải lên* (upload key).

## 3. GitHub Secrets

Repo → **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Giá trị |
|---|---|
| `KEYSTORE_BASE64` | toàn bộ nội dung `KEYSTORE_BASE64.txt` |
| `KEYSTORE_PASSWORD` | `KEYSTORE_PASSWORD` trong `secrets.txt` |
| `KEY_ALIAS` | `globalbook` |
| `KEY_PASSWORD` | `KEY_PASSWORD` trong `secrets.txt` |
| `GB_PROXY_URL` | Web app URL ở bước 1.5 |
| `GB_PROXY_TOKEN` | `GB_PROXY_TOKEN` trong `secrets.txt` (trùng `TOKEN` của Apps Script) |
| `ADMOB_APP_ID`, `ADMOB_BANNER`, `ADMOB_APP_OPEN`, `ADMOB_REWARDED` | đã có |

Hoặc dùng GitHub CLI (PowerShell, chạy trong thư mục repo):

```powershell
gh secret set KEYSTORE_BASE64 < ..\global-book-keystore\KEYSTORE_BASE64.txt
gh secret set KEYSTORE_PASSWORD
gh secret set KEY_ALIAS --body globalbook
gh secret set KEY_PASSWORD
gh secret set GB_PROXY_URL
gh secret set GB_PROXY_TOKEN
```
(lệnh không có `--body` sẽ hỏi giá trị để bạn dán vào.)

Thiếu keystore, CI vẫn build bằng keystore tạm (có cảnh báo) nhưng **không được** tải bản đó lên Play.
Thiếu `GB_PROXY_URL`, ứng dụng vẫn chạy nhưng không tự tải từ điển/NER (chỉ nhập file thủ công).

## 4. Kết quả build

Mỗi lần push lên `main` (hoặc chạy tay ở tab **Actions → Build Android release → Run workflow**), CI trả về đúng 2 artifact:

- `globalbook-release-aab`: AAB ký release, **quảng cáo AdMob thật**, dùng để tải lên Google Play.
- `globalbook-release-apk`: APK ký release, **quảng cáo test** của Google, để cài thử trên máy.

`versionCode` = số lần chạy workflow, `versionName` = `1.0.<số lần chạy>`.

## 5. Google Play Console

1. **Monetize → Subscriptions** tạo 2 gói:
   - Product ID `premium_plus`, base plan ID `monthly`, gia hạn hằng tháng, giá 1 USD.
   - Product ID `premium_pro`, base plan ID `monthly`, gia hạn hằng tháng, giá 5 USD.
2. **Policy → App content**: Privacy policy URL `https://lequang0996.github.io/global-book/privacy-policy.html`;
   Ads: *Có quảng cáo*; Advertising ID: *Có* (quảng cáo, phân tích); Data safety khai báo theo mục 2 của chính sách
   (Device or other IDs, App interactions cho quảng cáo; nội dung chương gửi tới AI; không bán dữ liệu; mã hoá khi truyền).
   Ứng dụng có tính năng AI tạo nội dung: đã có nút báo cáo nội dung trong trình đọc.
3. Bật GitHub Pages: repo → **Settings → Pages** → Source *Deploy from a branch* → `main` / `/docs`.
4. Ảnh: `store/icon-512.png`, `store/feature-graphic-1024x500.png`, ảnh màn hình trong `store/phone` và `store/tablet`.
5. AdMob: liên kết ứng dụng sau khi xuất bản, và tạo thông báo GDPR (Privacy & messaging → European regulations).
