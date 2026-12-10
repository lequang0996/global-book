# Hướng dẫn cài đặt: Apps Script, keystore, GitHub Secrets, Play Console

## 1. Máy chủ trung gian Google Apps Script (giấu link Drive)

Ứng dụng **không chứa** link hay ID thư mục Drive nào. Chúng chỉ nằm trong Script Properties của Apps Script,
chạy bằng tài khoản Google của bạn. Ứng dụng chỉ biết địa chỉ Apps Script (đã được niêm phong lúc build).

1. Mở https://script.google.com → **New project** → đặt tên `Global Book Proxy`.
2. Xoá nội dung `Code.gs` mặc định, dán toàn bộ file `server/apps-script/Code.gs` vào, lưu lại.
3. **Project Settings** (bánh răng) → **Script Properties** → **Add script property**, thêm:

   | Property | Giá trị |
   |---|---|
   | `TOKEN` | token ngẫu nhiên (mục 2.4, hoặc `GB_PROXY_TOKEN` trong `secrets.txt`) |
   | `DICT_FOLDER` | ID thư mục từ điển QT |
   | `NER_FOLDER` | ID thư mục NER (chứa `analyzer.zip`, hoặc thư mục `model/` với `lac_weights.bin`, `word.dic`, `tag.dic`, `q2b.dic`) |
   | `TRANSLATED_FOLDER` | ID thư mục `Translated` |
   | `CONFIG_FOLDER` | ID thư mục cấu hình |
   | `VOICES_FOLDER` | ID thư mục giọng đọc Piper (`ngochuyennew.onnx` + `.onnx.json`, `en_US-lessac-high.onnx` + `.onnx.json`); chia sẻ "Bất kỳ ai có đường liên kết" như các thư mục khác |

   | `FEEDBACK_EMAIL` | (tuỳ chọn) email nhận góp ý từ app; bỏ trống thì gửi về email của tài khoản chạy script |

   ID thư mục là phần sau `/folders/` trong link Drive.
4. Chọn hàm `selfTest` → **Run** → cấp quyền Drive. Nhật ký phải in ra số file từ điển/NER/cấu hình.
5. **Deploy → New deployment** → loại **Web app** → *Execute as*: **Me** → *Who has access*: **Anyone** → **Deploy**.
   Sao chép **Web app URL** (dạng `https://script.google.com/macros/s/.../exec`).
6. Khi sửa `Code.gs`: **Deploy → Manage deployments → Edit → Version: New version** để giữ nguyên URL.
   Bản có Góp ý dùng thêm quyền gửi email (MailApp): sau khi dán `Code.gs` mới, chạy hàm `authorizeMail` một lần
   để cấp quyền "Send email as you", rồi mới tạo version mới. Gmail thường giới hạn khoảng 100 email/ngày.

### Bản biên tập trên Drive
Mỗi truyện là **một file EPUB** nằm thẳng trong Translated (`Tên Trung - Tên Việt.epub`, không có thư mục riêng) chứa mọi chương đã biên tập
(mục lục tự cập nhật, tải về đọc được ngay). Chương mới được thêm vào, chương biên tập lại thì ghi đè.
Truyện còn thư mục riêng kiểu cũ (EPUB hoặc các file `Chương N - ….txt` bên trong) tự được gộp vào file EPUB ở lần ghi tiếp theo rồi thư mục cũ bỏ vào thùng rác.

### Kiểm tra và xử lý lỗi
- Trên GitHub: **Actions → proxy-check → Run workflow**. Workflow gọi thử mọi hàm proxy và in ✔/✘:
  manifest, config, không lộ API key, từ chối token sai, configAppend,
  và ghi/đọc/tìm chương trong `Translated/_GB_SelfTest.epub` (có thể xoá file này sau khi kiểm tra).
- `putChapter … Access denied: DriveApp`: tài khoản chạy Apps Script **không ghi được** vào thư mục Translated.
  Khi đó chương biên tập không bao giờ được đẩy lên Drive, nên người dùng khác cũng không dùng lại được. Cách sửa:
  1. Dán bản `Code.gs` mới nhất, chọn `selfTest` → **Run**, rồi chấp nhận mọi quyền Drive được hỏi.
     Nhật ký sẽ in chủ sở hữu thư mục Translated và kết quả tạo/xoá file thử `_gb_selftest.txt`.
  2. Nếu ghi thất bại: chia sẻ thư mục Translated cho tài khoản đó với quyền **Người chỉnh sửa**,
     hoặc tạo Apps Script bằng chính tài khoản sở hữu thư mục.
  3. Kiểm tra *Execute as*: **Me** (không phải *User accessing the web app*).
  4. **Deploy → Manage deployments → Edit → New version**, rồi chạy lại workflow proxy-check.
- `config.json vẫn còn trường api_keys`: Apps Script đang chạy bản cũ. Dán `Code.gs` mới, rồi deploy **New version**.

### Chia sẻ thư mục
- **Từ điển** và **NER**: file cần ở chế độ *Bất kỳ ai có đường liên kết đều xem được* để ứng dụng tải trực tiếp
  (file lớn vượt giới hạn của Apps Script). Ứng dụng chỉ nhận ID từng file khi cần tải, không nhận ID thư mục.
- **Translated** và **Config**: nên chuyển về **Hạn chế** (chỉ bạn). Apps Script chạy bằng tài khoản của bạn nên vẫn đọc/ghi được.
  Vì các link này đã từng được chia sẻ công khai, nên tắt chia sẻ công khai để người khác không mở được.

## 2. Keystore ký ứng dụng

Một keystore đã được tạo sẵn **ngoài repo** tại `C:\Users\admin\Desktop\github\global-book-keystore\`
(`globalbook-release.jks`, `KEYSTORE_BASE64.txt`, `secrets.txt`). Bạn có thể dùng luôn, hoặc tự tạo keystore mới theo các bước dưới.

### Tự tạo keystore (Windows, PowerShell)

1. Cần JDK. Nếu đã cài Android Studio thì có sẵn `C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe`. Kiểm tra:
   ```powershell
   keytool -help
   ```
   Nếu báo không tìm thấy lệnh, thay `keytool` bằng `& "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe"`.
2. Tạo thư mục **ngoài repo** rồi tạo keystore. Lệnh sẽ hỏi mật khẩu (nhập 2 lần, ghi lại cẩn thận):
   ```powershell
   mkdir C:\Users\admin\Desktop\github\global-book-keystore -Force; cd C:\Users\admin\Desktop\github\global-book-keystore
   keytool -genkeypair -v -keystore globalbook-release.jks -storetype PKCS12 -alias globalbook -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=FWs Studio, O=FWs Studio, C=VN"
   ```
   Với PKCS12, mật khẩu key trùng mật khẩu keystore.
3. Chuyển keystore sang base64 để dán vào GitHub Secret `KEYSTORE_BASE64`:
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\globalbook-release.jks")) | Set-Content -NoNewline KEYSTORE_BASE64.txt
   ```
4. Tạo token ngẫu nhiên cho Apps Script (dùng cho `TOKEN` và `GB_PROXY_TOKEN`):
   ```powershell
   -join (1..48 | ForEach-Object { '0123456789abcdef'[(Get-Random -Maximum 16)] })
   ```
5. Xem vân tay SHA-256 khi cần:
   ```powershell
   keytool -list -v -keystore globalbook-release.jks -alias globalbook
   ```

⚠️ Sao lưu `globalbook-release.jks` và mật khẩu vào nơi an toàn (USB, trình quản lý mật khẩu). **Không** commit lên GitHub
(`.gitignore` đã chặn `*.jks`). Nên bật **Play App Signing** (mặc định cho ứng dụng mới): khi đó keystore này là *khoá tải lên*,
nếu mất có thể yêu cầu Google đặt lại.

## 3. GitHub Secrets

Repo → **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Giá trị |
|---|---|
| `KEYSTORE_BASE64` | toàn bộ nội dung `KEYSTORE_BASE64.txt` |
| `KEYSTORE_PASSWORD` | `KEYSTORE_PASSWORD` trong `secrets.txt` |
| `KEY_ALIAS` | `globalbook` |
| `KEY_PASSWORD` | `KEY_PASSWORD` trong `secrets.txt` |
| `GB_PROXY_URL` | Web app URL ở bước 1.5 |
| `GB_PROXY_TOKEN` | token ở bước 2.4 hoặc trong `secrets.txt` (trùng `TOKEN` của Apps Script) |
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
2. **Policy → App content**: Privacy policy URL `https://lequang0996.github.io/fwsandroid/global-book/`;
   Ads: *Có quảng cáo*; Advertising ID: *Có* (quảng cáo, phân tích); Data safety khai báo theo mục 2 của chính sách
   (Device or other IDs, App interactions cho quảng cáo; nội dung chương gửi tới AI; không bán dữ liệu; mã hoá khi truyền).
   Ứng dụng có tính năng AI tạo nội dung: đã có nút báo cáo nội dung trong trình đọc.
3. **Policy → App content → Foreground service permissions**: khai báo loại *Media playback* cho tính năng
   "Nghe truyện bằng TTS khi tắt màn hình/chuyển ứng dụng" (người dùng bấm nút loa để bắt đầu, thông báo luôn hiển thị
   nút tạm dừng/dừng). Có thể đính kèm video quay màn hình ngắn khi Google yêu cầu.
4. Bật GitHub Pages: repo → **Settings → Pages** → Source *Deploy from a branch* → `main` / `/docs`.
5. Ảnh: `store/icon-512.png`, `store/feature-graphic-1024x500.png`, ảnh màn hình trong `store/phone` và `store/tablet`.
6. AdMob: liên kết ứng dụng sau khi xuất bản, và tạo thông báo GDPR (Privacy & messaging → European regulations).

## 6. Chạy thử bản web với dữ liệu thật (chỉ khi dev)

`npm run dev` dùng proxy giả lập trong `scripts/dev-proxy.mjs`, đọc ID thư mục từ `.env.local` (đã gitignore):

```
VITE_GB_DEV_PROXY=1
GB_DEV_DICT_FOLDER=...
GB_DEV_NER_FOLDER=...
GB_DEV_TRANSLATED_FOLDER=...
GB_DEV_CONFIG_FOLDER=...
```
Proxy này chỉ có khi chạy dev, không nằm trong APK/AAB. Bản biên tập/cấu hình ghi khi dev được lưu vào `.devdrive/` trên máy.
