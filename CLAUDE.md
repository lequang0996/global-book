# CLAUDE.md — Global Book: Read All In One

Ứng dụng Android (Capacitor 9) đọc truyện: nhập EPUB/TXT, đọc online (sto9), convert QT trên máy, NER (LAC) trên máy,
biên tập tiếng Việt trên máy bằng HachimiMT, dịch sang ngôn ngữ khác bằng Gemini, TTS, AdMob, Play Billing, In-App Update. Giao diện Preact, hiển thị tốt trên
điện thoại, máy tính bảng và web (web chỉ là cách hiển thị, sản phẩm là app). App ID `com.fws.globalbook`, nhà phát triển FWs.

## Lệnh
- `npm run dev`: chạy giao diện ở http://localhost:5173 (tính năng native bị tắt/thay thế trên web)
- `npm run build`: typecheck + build vào `dist/`
- `npx -y node@24 node_modules/@capacitor/cli/bin/capacitor sync android`: Capacitor CLI cần Node ≥ 24
- `npm run icons`: tạo icon launcher, splash, `store/icon-512.png`, feature graphic (sharp)
- `npm run screenshots`: chụp ảnh store vào `store/phone/` (chỉ điện thoại, giao diện sáng, tiếng Việt + tiếng Anh, 8 màn; cần dev server đang chạy + Chrome; dùng playwright-core)
- Không có Android SDK trên máy dev: APK/AAB chỉ build trên GitHub Actions (`.github/workflows/build.yml`)
- `python tools/crash_check.py static|device|retrace`: CI chạy sau khi build (kiểm tra R8/plugin/ID quảng cáo test-thật, rồi mở APK trên máy ảo Android: mở lạnh, chuyển nền, các luồng chính qua `tools/flow_check.mjs` (điều khiển WebView bằng DevTools + móc `window.__gbTest` trong `src/testHook.ts`, chỉ có ở bản APK quảng cáo test và bản web dev), monkey; crash/ANR làm build thất bại, stack trace trong tóm tắt của lần chạy). Thêm tính năng mới thì thêm bước vào flow_check. Từ điển + model cho máy ảo lấy từ kho cache của CI (`tools/res_mirror.mjs`, `actions/cache` khoá theo id + thời điểm sửa của file, http://127.0.0.1:8765 qua `adb reverse`, chỉ APK thử: `VITE_GB_DL_MIRROR` + `net_test.xml`; không kết nối được thì tải Drive) để CI không tốn lượt tải của file trên Drive

## Quy tắc bắt buộc
- **Không bao giờ** ghi link/ID thư mục Google Drive của chủ ứng dụng vào repo hay vào app. Chúng chỉ ở Script Properties
  của `server/apps-script/Code.gs`. App gọi proxy qua `src/core/remote.ts`; địa chỉ proxy được niêm phong lúc build
  (`scripts/seal.mjs` → `VITE_GB_SEALED`, giải ở `src/core/env.ts`).
- Sao lưu / khôi phục bằng file .gbk (`src/core/backup.ts`, chuyển sang máy bất kỳ) chỉ gói Plus/Pro (`bkLocked` trong `Settings.tsx`). Bản tự động `autobackup/globalbook.gbk` (thư mục riêng
  của app, ≤ 20 MB) được Android Auto Backup (`backup_rules.xml`, `data_extraction_rules.xml`: chỉ thư mục đó) giữ trên tài khoản Google;
  cài lại app thì tự khôi phục khi chưa có truyện (gồm kim cương, API key).
- Không commit keystore, mật khẩu, `.env*`, `keystore.properties`.
- CI chỉ trả 2 artifact: `globalbook-release-aab` (AdMob thật) và `globalbook-release-apk` (AdMob test).
- Mọi chương sau convert/biên tập phải có tiêu đề dạng `Chương X: Tên` (`normalizeHeading`/`ensureHeading` trong `src/core/text.ts`).
  Số chương: mục lục trang nguồn đọc bằng `tocHeading` (`library.ts`: mẫu chương của cấu hình, bỏ tiền tố quyển `stripVolume` ("第一卷 第3章"),
  "1.Tên", "第354 Tên", bỏ số lặp trong tên "第161章 161.Tên"); chương không ghi số đánh theo vị trí (`numberToc`: khoảng trống khớp đúng vị trí giữa hai chương có số thì lấp theo vị trí, còn lại số chương trước + 1, trừ thông báo
  `isNoticeTitle` và chương phụ 序章/楔子/番外… `isSideTitle`); bỏ ghi chú tác giả cuối tên ("（4.1K字-求訂閱）", `cleanTocTitle`); truyện đã lưu được sửa
  bằng `repairNumbers` (mở trang truyện / Tải xuống; chương mất số thì khi mở trang truyện đọc lại mục lục trang nguồn MỘT lần, kv `tocfix1:<id>`, lấy số theo link chương,
  sửa cả tiêu đề bản biên tập). KHÔNG được xoá số chương hay bản biên tập khi đọc danh sách chương: truyện đánh số lại theo quyển có số trùng là bình thường
  (đã bỏ `fixExtraNumbers` vì nó xoá số + bản biên tập của quyển 1). Dấu ghi chú "(*)" của từ điển Names bị bỏ khi dịch (`firstMeaning`). Bấm Tải xuống / Biên tập cả truyện / Dịch cả truyện biên tập mọi chương trừ thông báo (`userEditable`).
  Tiêu đề lặp ở đầu nội dung (cùng số chương hoặc cùng tên) bị bỏ ở mọi bản (`dropRepeatHeading`: convert, biên tập, EPUB).
  CI (`flow_check`, `tocCheck`) đọc mục lục thật của mỗi nguồn, cảnh báo khi < 80% chương có số.
- Prompt biên tập không được chứa nội dung 18+ (`stripAdult` trong `src/core/config.ts`).
- Ngôn ngữ đọc (Cài đặt, và trong trình đọc: nút chọn bản → "Ngôn ngữ đọc"; `READ_LANGS` trong `src/core/langs.ts`; mặc định theo ngôn ngữ giao diện;
  giao diện tiếng Việt thì luôn đọc tiếng Việt và ẩn mọi phần chọn ngôn ngữ đọc/bản dịch, `canChooseReadLang`): tiếng Việt = bản biên tập; ngôn ngữ khác
  (English, Español, 日本語…) = Gemini dịch từ bản biên tập tiếng Việt (`translateChapter`, loại văn bản `tr:<mã>`), chỉ dùng `TRANSLATE_MODELS`
  (gemini-3.5-flash-lite → gemini-3.1-flash-lite); khi đọc ngôn ngữ khác tiếng Việt thì MỌI lệnh Gemini (kể cả bước biên tập tiếng Việt
  trước khi dịch, phần hiển thị, tìm kiếm) chỉ dùng `TRANSLATE_MODELS` (`generate` tự chọn theo `translating()`); đọc tiếng Việt thì biên tập theo `MODEL_ORDER`.
  Gemini gọi kiểu luồng (SSE, `callStream`) để vòng tròn hiện % theo số dòng đã nhận (không được thì gọi kiểu thường); model quá tải (503)
  tạm tránh 15 giây, mọi model quá tải thì báo `geminiBusy` (không phải hết quota, không đánh dấu chương lỗi). Bản dịch khi chương đã có
  bản biên tập thì không phân tích tên lại.
  Đọc ngôn ngữ khác tiếng Việt thì phần hiển thị (tên truyện, tác giả, giới thiệu, tên chương ở thư viện/trang truyện/mục lục/trình đọc,
  chữ của trang Đọc online) cũng được Gemini dịch theo lô (`tx` trong `src/core/metaTr.ts`, `TRANSLATE_MODELS`, lưu kv `mtr:<mã>` trên máy);
  chưa có key / chưa dịch xong thì hiện bản tiếng Việt. Danh sách xoá bản dịch ghi rõ ngôn ngữ của từng bản.
  Tìm kiếm ở Đọc online khi đọc ngôn ngữ khác: từ khoá không dấu tiếng Việt được đổi sang chữ Hán bằng tên đã dịch + Gemini (`zhFromForeign`),
  từ khoá tiếng Việt vẫn dùng `zhQuery` (từ điển QT).
- **Truyện luôn nằm trên máy người dùng**: nguyên văn, bản biên tập, bản dịch, từ điển tên riêng chỉ lưu trong IndexedDB,
  KHÔNG gửi lên Drive / Apps Script (Apps Script không có action nào nhận hay trả truyện; `proxy-check` kiểm tra putChapter/getChapter/findStory
  bị từ chối). Apps Script chỉ còn: manifest/config (nguồn dự phòng của gói GitHub), configAppend (chỉ `regex_rules.json`), feedback.
  Truyện nhập từ file EPUB/TXT biên tập/dịch miễn phí như truyện online. Văn bản chỉ sửa tay bằng "Sửa" (bôi đen ở tab Biên tập; `localFix`,
  blob `local:fix` trong `config.ts`: thay cụm chữ cho MỌI chương khi hiển thị / nghe, chỉ lưu trên máy, xem / xoá ở nút "Chữ đã sửa" (bút chì) trên thanh trên của trình đọc),
  ngoài ra có "Biên tập lại chương này" (ghi đè bản trên máy) và ở tab bản dịch "Dịch lại chương này". Chương không có số (lời cảm tạ, thông báo…) có `number` rỗng,
  bị bỏ qua khi tự biên tập nền (chỉ biên tập khi người dùng bấm).
- Biên tập truyện Trung (đọc tiếng Việt và cả bước tiếng Việt trước khi dịch): HachimiMT trên máy (`src/core/mt/hachimi.ts`,
  `src/workers/mt.worker.ts`, Marian zh→vi ngocdang83/HachimiMT-60-QT CC-BY-4.0, ONNX int8, lô 8 câu, giải mã tham lam; Android chạy bằng ONNX Runtime gốc (`HachimiPlugin.java` + `MtCore.java`, cùng thuật toán với `mt.worker.ts`, kết quả giống hệt; 1 LUỒNG (đo trên Redmi Note 13 Pro+: 1 luồng nhanh nhất và tốn CPU bằng nửa 2 luồng; 3–4 luồng chậm hơn, tốn hơn), lô 8 (lô 16 như nhau, lô 4 chậm hơn), TẮT quay chờ luồng phụ `allow_spinning=0`; log `GbMt` ghi thời gian + CPU mỗi lượt, `translate` nhận `threads` để đo thử; đo trên Redmi ~8 giây/chương thay vì ~50 giây WASM; Android KHÔNG còn chạy WASM, model chỉ MỘT bản (chủ app chọn): file trong `files/mt` (tải hachimi.zip thì giải nén ở JS rồi chép thẳng sang code Android, `putNativeModel`; IndexedDB chỉ giữ `mt:tok`; bản cũ còn mt:enc/mt:dec thì chép sang một lần rồi xoá, `dropIdbModel`); `mtReady` trên Android cần file của code Android (`nativeModelVer`); giải phóng sau 3 phút không dùng), bản web dùng onnxruntime-web WASM 1 luồng (`mt.worker.ts`);
  bộ tách từ SentencePiece BPE viết lại ở `src/core/mt/tokenizer.ts`, phải khớp MarianTokenizer). Đầu vào là nguyên văn đã xoá rác (giản thể),
  câu > 120 chữ chia theo dấu kết câu; tên trong từ điển riêng của truyện (≥ 2 chữ) thay bằng tên giữ chỗ 张三… rồi đổi lại Hán Việt, mất tên giữ chỗ
  thì dịch lại câu đó để nguyên chữ Hán; tên nằm trọn trong một thành ngữ và ngắn hơn nó (獵心喜 trong 見獵心喜) KHÔNG thay (`insideIdiom`, `src/core/idioms.ts`: ~30 nghìn thành ngữ giản thể từ chinese-xinhua MIT, `src/assets/idioms.json` dựng bằng `scripts/idioms/build.mjs`, giấy phép `src/assets/idioms-LICENSE.txt`), AI dịch cả thành ngữ (thử trên máy tính: AI tự dịch đúng nghĩa thuần Việt ~97% thành ngữ; thay thành ngữ bằng tên giữ chỗ rồi đổi lại nghĩa làm câu sai trật tự nên KHÔNG dùng, chèn chữ Việt vào câu tiếng Trung thì AI dịch hỏng); AI để nguyên âm Hán Việt của thành ngữ có nghĩa trong `scripts/idioms/meanings.txt` (148 thành ngữ lấy từ số liệu thật của ~12.700 chương; thành ngữ Hán Việt đã quen dùng như "hôn mê bất tỉnh" cố ý không có) thì đổi sang nghĩa thuần Việt (`plainIdioms`); bản convert (QT) cũng không dùng tên riêng của truyện nằm trong thành ngữ; tiêu đề lấy từ bản convert; sau đó `tidyLines` (viết hoa đầu câu) + `checkHeading`. Không gọi Gemini, không cần API key,
  mỗi lần một chương (`maxParallel`). Model là `hachimi.zip` (encoder.onnx, decoder.onnx, tok.json) trong thư mục NER trên Drive, tải cùng lượt đầu
  với từ điển (không bắt buộc để mở app, `mtReady`), lưu mã hoá `mt:enc`/`mt:dec`/`mt:tok`; CI cache tự có vì `res_mirror` lấy cả thư mục NER.
  Bản web dev đọc file đặt ở `.devdrive/mt/`. Giao diện KHÔNG ghi tên model: gọi là "AI chuyên dụng" (en: dedicated AI); NER trên giao diện gọi là "Phân tích Names". Trang Tài nguyên ghi cấu hình máy tối thiểu / nên dùng (`MtSpecs`). Giao diện tiếng Việt ẩn ô API key Gemini
  (chỉ hiện khi đã có key hoặc được chuyển tới). Chỉ truyện tiếng Trung có tab Biên tập / bản dịch / "Biên tập cả truyện" / tự biên tập nền (`canEdit` trong `settings.ts`), ở mọi ngôn ngữ đọc:
  bản dịch ngôn ngữ khác BẮT BUỘC dịch từ bản biên tập tiếng Việt; truyện ngôn ngữ khác chỉ đọc bản gốc. Gemini chỉ còn dùng để dịch bản biên tập tiếng Việt sang ngôn ngữ khác
  (nhánh biên tập bằng Gemini ở `editor.ts` không còn được gọi).
- Biên tập bằng Gemini (`src/core/editor.ts`, `src/core/gemini.ts`): gửi bản convert nguyên vẹn; chương > 4000 từ chia đều, không cắt giữa đoạn,
  mỗi phần ≥ 1500 từ. Model cố định theo thứ tự `MODEL_ORDER` (3.6 → 3 → 4 → 3.8, không có chọn model trong Cài đặt);
  hết quota một key -> key tiếp theo, hết mọi key -> model tiếp theo; lỗi khác (kể cả lệch số dòng) dùng chung tối đa 3 lần thử lại
  cho cả chương (5, 10, 15 s), hết lượt thì bỏ qua chương, máy đó không tự thử lại trong ngày (`failedToday` trong `queue.ts`).
  Các phần được ghép lại đúng vị trí dòng gốc. Sau biên tập `tidyLines` (đã bỏ hẳn `tu_cum_thay_the.json` / `cum_ngoai_le.json`: không tải, không áp),
  `fixCase` (viết thường trừ tên riêng lấy từ token name/story của bản convert, viết hoa đầu câu), soát lỗi (`fixLeftovers`: dòng còn chữ Hán / câu tiếng Anh gửi Gemini sửa, chỉ dùng `TRANSLATE_MODELS`;
  kiểm tra cắt cụt `truncation` trong `gemini.ts`: dòng dài còn < 40%, dòng cuối đứt giữa câu, cả phần < 60% → thử lại từng phần, soát lần cuối cả chương thì không lưu;
  luồng SSE đóng mà không có finishReason cũng coi là cụt), rồi `checkHeading`.
- Bộ QT (`best` trong `src/core/qt/engine.ts`): truyện chỉ dùng tên riêng của truyện, KHÔNG dùng file Names chung (Names chung chỉ cho trang Đọc online / không có truyện).
  Khớp dài nhất; cùng độ dài: tên riêng của truyện > VP riêng của máy (sửa trong trình đọc) > đại từ > VP chung; VP riêng thắng cả VP chung dài hơn,
  tên riêng ngắn không lấn cụm VP chung dài hơn. Họ 1 chữ + chức danh (陈大人, 齐公子: `SURNAME`, `TITLES`) đọc âm Hán Việt và viết hoa họ.
- Màn hình convert không có chạm vào chữ để tra/sửa (chỉ bôi đen để tra/xoá rác).
- Tab Nguyên văn của truyện tiếng Trung luôn hiện chữ giản thể (`rawView` trong `Reader.tsx`, cả khi nghe TTS); nguồn phồn thể (twkan…)
  vẫn lưu nguyên trên máy, xoá rác từ tab này đổi đoạn bôi đen về đúng chữ gốc như tab Convert.
- Xoá rác (bôi đen -> "Xoá rác" trong trình đọc) chỉ lưu trên máy (`localJunk`, blob `local:junk` trong `src/core/config.ts`), không gửi lên Drive;
  cấu hình trên Drive là bản gốc dùng chung. App áp dụng cả mẫu chung (Drive) lẫn mẫu riêng của máy; bỏ mẫu riêng thì đoạn đó hiện lại.
  Thanh trên của trình đọc: tìm chữ trong chương, tên riêng của chương (NER), chữ đã sửa (chỉ truyện Trung), quản lý xoá rác riêng.
  Thanh bôi đen ở tab Biên tập có Sửa, Nghe, Báo cáo và Xoá rác; tab Dịch có Nghe, Báo cáo và Xoá rác.
- Tự biên tập nền (`autoQueue` trong `queue.ts`, không có tuỳ chọn trong Cài đặt): chỉ chương đang đọc + 2 chương tiếp theo
  (`AUTO_AHEAD`), và 2 chương sau chỉ khi đã tải (không tự tải thêm để biên tập); chương chưa có bản biên tập trên máy thì biên tập
  (cần Gemini mà chưa có API key, hoặc chưa có HachimiMT thì không làm gì). Một truyện một lúc (việc người dùng tự xếp `user` được giữ),
  tối đa 2 lệnh Gemini cùng lúc, HachimiMT 1 chương (`maxParallel`).
  Tiến độ biên tập hiện trong menu → "Tải xuống" (ước lượng thời gian `editEta`, huỷ);
  "Biên tập cả truyện" (truyện nhập từ máy) / "Tải xuống" xếp việc `user`, lưu kv `ed:queue`, mở lại app thì làm tiếp (`restoreEdits`).
- Phân tích tên khi đọc: chương đang đọc + chương tiếp theo.
- "Tải xuống" GỘP 3 bước (chốt với chủ app): tải -> phân tích Names (tự lưu tên mới) -> biên tập. Biên tập CHỈ bắt đầu khi truyện đã tải xong hết (hoặc hết lượt tải theo gói, trạng thái `limit`) VÀ Names xong mọi chương đã tải (`held` trong `queue.ts`: `dlBusy` của `download.ts` (đang chạy / chờ lượt / tạm nghỉ vì xác minh, Android: cả lúc vừa bấm chưa nhận, mở app chưa đọc trạng thái) + `nerBusy`; `kickEdits` khi trạng thái tải đổi; dòng trạng thái `pipeEditHeld`); tự biên tập khi đọc (không phải `user`) không chờ. Chương mới tự tải (gói Pro) chạy GIỐNG bấm nút Tải xuống: tải mọi chương thiếu, rồi Names + biên tập mọi chương đã tải chưa biên tập (`afterDownload` gom cả chương cũ, chương cũ chưa có Names gom một lần mỗi lần mở app `primed`). Menu Tải xuống: mỗi dòng có nút X (đang chạy: huỷ; đã xong: bỏ khỏi danh sách `dropEditStat`), cuối danh sách hai nút đỏ cạnh nhau "Dừng tất cả biên tập" (`stopAllEdits`, hỏi xác nhận) và "Xoá truyện đã xong" (`.dl-foot`). Chi tiết cũ (`afterDownload` trong `queue.ts`,
  gọi từ `download.ts` khi chương tải xong (web: vòng tải; Android: `doIngest`) và khi bấm nút với các chương đã tải: chương đã tải chỉ Names + biên tập).
  Phân tích Names chạy trước trong hàng riêng (`nerChain`, nhanh); chương được xếp biên tập `user` (bước biên tập chỉ `autoNames` khi chương chưa phân tích, `nerDone`);
  mục lục trang nguồn dạng "1.齊彧" nhận số chương bằng `tocHeading` (bản cũ đã lưu thì `repairNumbers` sửa khi mở trang truyện / khi tải), vì chương không có số không được tự biên tập; không biên tập được (chưa có AI chuyên dụng / bản dịch chưa có key)
  thì chỉ phân tích Names. Giới hạn gói theo logic Tải xuống (lượt tải/ngày, số truyện cùng lúc); bước Names/biên tập không có giới hạn riêng.
  Trang truyện chỉ còn MỘT nút (truyện online "Tải xuống", truyện nhập từ máy "Biên tập cả truyện") với tiến độ x/y từng bước (`Pipeline.tsx`:
  `usePipeCounts`, `PipeMeters`, số chương đã phân tích = kết quả LAC lưu `ner3:` (`nerAnalyzedCount`); tổng của bước biên tập / dịch chỉ tính chương biên tập được (`userEditable`: bỏ thông báo không có số của tác giả), nên số còn lại khớp với hàng biên tập); menu thanh trên chỉ còn mục "Tải xuống"
  (`Downloads.tsx`) gồm cả 3 bước (không còn mục Biên tập / Phân tích Names riêng). Số x/y: số đã xong màu vàng, dấu "/" xanh navy (`--accent`), tổng màu đỏ.
  Giao diện không phải tiếng Việt: thêm thẻ "Dịch cả truyện" (`TranslateAllCard` trong `Story.tsx`): chọn ngôn ngữ (nhớ `gb.trAllLang`, mặc định ngôn ngữ đọc),
  xếp việc `tr:<mã>` cho các chương đã có trên máy (cần API key Gemini, chương chưa biên tập thì biên tập trước), x/y số chương đã dịch (`textCount`),
  dịch sang ngôn ngữ khác ngôn ngữ đọc thì hỏi đổi ngôn ngữ đọc. Tên bỏ qua khi tự lưu (dính chữ / trùng từ thường) được gom
  theo truyện (kv `ner:skip:<id>`, `getSkipped`/`addSkipped` trong `analyze.ts`) và xem / tự thêm ở Từ điển riêng của truyện → "tên bỏ qua" (`SkippedNames.tsx`).
- Tab Bản dịch, và tab Biên tập của truyện không phải tiếng Trung (`needsGemini` trong `settings.ts`), bắt buộc có API key Gemini: chưa có thì không vào tab, chuyển thẳng đến ô nhập key
  trong Cài đặt (`route settings focus: 'gemini'`) sau hộp thoại giải thích (`askGeminiKey` trong `kit.tsx`, nút "Nhập API key" / Huỷ).
- Góp ý (menu thanh trên, `src/ui/Feedback.tsx`, `src/core/feedback.ts`): tối đa 3000 từ (không phải ký tự), 3 ảnh (thu nhỏ ≤ 1600px JPEG),
  email liên hệ tuỳ chọn; gửi qua action `feedback` của Apps Script (MailApp) đến Script Property `FEEDBACK_EMAIL` hoặc tài khoản chạy script,
  mỗi máy 5 lần/giờ. Không ghi email nhận góp ý vào repo/app. Bản web dev chỉ ghi vào `.devdrive/feedback/`. flow_check không bấm gửi.
- Báo cáo nội dung AI (chính sách AI của Google Play; `src/ui/Report.tsx`): tab Biên tập/bản dịch có nút "Báo cáo nội dung" cuối chương và "Báo cáo"
  trên thanh bôi đen; chọn lý do (bắt buộc), ghi chú, email tuỳ chọn; gửi qua cùng action `feedback` với `kind: 'report'` (tiêu đề email
  "Báo cáo nội dung AI"), kèm tên truyện, chương, bản nào, đoạn bôi đen (≤ 2000 ký tự). Chung giới hạn 5 lần/giờ; dev ghi `.devdrive/report/`.
- Ô gõ chữ (tìm kiếm, tên, ghi chú, sửa chữ…) dùng `TextInput` / `TextArea` trong `kit.tsx` (không ghi giá trị vào ô khi đang gõ),
  không dùng `<input value=…>` có điều khiển: app ghi lại giá trị làm hỏng chữ đang soạn của bàn phím Telex/VNI trên điện thoại.
- Mục lục (`ChapterList` trong `Story.tsx`, dùng ở trang truyện và trình đọc): nút sắp xếp Tăng dần / Giảm dần (nhớ trên máy, `gb.tocDesc`),
  nút lên đầu / xuống cuối chỉ hiện khi đang lướt danh sách (> 30 chương).
- Nghe (TTS, `tts.ts`): trên Android vòng đọc chạy trong code Android (`TtsPlayer.java`, giống vBook): JS gửi các câu của chương (`play`) và nạp sẵn 2 chương kế, nạp bù mỗi lần sang chương
  (`setQueue`, `AHEAD`). Đo trên Redmi: tắt màn hình ~2 phút là trang WebView bị coi là tab nền và dừng hẳn (JS không nhận sự kiện sang chương),
  nên mỗi lần Android sang chương / hết chương nạp sẵn thì ĐÁNH THỨC JS (`wake` trong `ReaderAudioPlugin.java`: báo WebView cửa sổ đang hiện + resumeTimers
  tới khi JS gửi xong `setQueue`, tối đa 90 giây, rồi trả lại trạng thái thật; chỉ vài giây mỗi chương, không báo liên tục như mẹo cũ);
  hết chương nạp sẵn thì Android chờ JS tới 10 phút (`needNext`). HyperOS (ProcessPowerCleaner "ScreenOffCPUCheckKill") giết tiến trình vẽ của WebView khi tắt màn hình mà nó dùng > 2% CPU trong 10–25 phút (biên tập nền); mặc định Android tắt luôn cả app nên giọng đọc dừng sau 40–60 phút (đo trên Redmi): `MainActivity` nhận `onRenderProcessGone` (cả WebView ẩn của `WebPagePlugin`), app sống tiếp (TtsPlayer, hàng tải, AI biên tập là code Android), dựng lại Activity; JS mở lên thì nối lại phiên nghe đang chạy (`reattachTts` trong `src/core/ttsChapters.ts`: lấy chương kế thẳng từ IndexedDB, không cần trình đọc) và biên tập tiếp (`restoreEdits`). Đồng hồ quảng cáo TTS chỉ hiện quảng cáo khi Activity đang trên màn hình (`appStateChange`), không dựa vào `visibilityState` (lúc đánh thức JS khi tắt màn hình WebView báo đang hiện). Bộ convert tra thẳng trong khối từ điển theo chữ đầu (`buildLex` không chép Map; trước chiếm ~40% CPU của JS khi biên tập nền), `toSimplified` nhớ kết quả chuỗi ngắn. Log đo việc nghe ở logcat thẻ `GbTts` (JS ghi qua `ReaderAudio.log`), Android tự đọc từng câu, tự sang chương, giữ audio focus + MediaSession (`androidx.media`, thông báo MediaStyle, nút tai nghe) + dịch vụ
  `ReaderAudioService` (mediaPlayback); JS chỉ nhận sự kiện (`seg`, `chapter`, `needNext`, `end`, `state`) để tô sáng. Lý do: HyperOS/MIUI (Greeze) đóng băng
  app chỉ có vòng đọc JS khi chạy nền dù có foreground service. Bản web vẫn dùng vòng đọc JS. Giọng của máy: câu kế được xếp sẵn trong engine (`QUEUE_ADD`) để đọc liền không có khoảng lặng giữa các câu (rõ ở tốc độ cao). Hẹn giờ tắt (`setSleep`): hết giờ thì đọc nốt chương đang nghe rồi dừng, do code Android tự làm (chạy cả khi tắt màn hình); mốc giờ là số ms lớn hơn int nên plugin đọc bằng `getData().opt` (`call.getDouble` trả null với Long: lỗi cũ làm hẹn giờ không chạy). Nhớ câu đang đọc sau MỖI câu (`remember`, localStorage `gb.ttsResume`,
  phía Android thêm SharedPreferences `gb_tts`) để app bị tắt khi đang nghe thì nghe tiếp đúng chỗ. Quyền gửi thông báo (Android 13+) chỉ xin khi bắt đầu nghe / tải / biên tập.
- Đọc trang nguồn + tải chương theo cách vBook (chốt với chủ app): trên Android các SiteAdapter (TypeScript) chạy trong engine JS của code Android
  (QuickJS `wang.harlon.quickjs`, MIT; `ScriptEngine.java`, bundle `assets/engine.js` dựng bằng `scripts/build-engine.mjs` từ `src/engine/` với linkedom, KHÔNG commit;
  host `http`/`sleep`/`page` (WebView khi trang đòi)/`gbk` đồng bộ trong Java). JS gọi qua plugin `Engine` (`EnginePlugin.java`, `src/core/web/site.ts`: `siteFor` trả
  adapter proxy trên Android, bản web dùng adapter thật). Tải chương là hàng đợi của code Android (`Downloader.java`, luồng riêng, lưu `files/dl/state.json`,
  chương tải xong ghi file tạm `files/staged/` (`Staged.java`), JS nạp vào IndexedDB khi mở app / quay lại (`ingestStaged` trong `download.ts`));
  tải xong lượt đầu thì tự tải lại các chương lỗi MỘT lần. Gói Pro: `UpdateWorker` (WorkManager, mỗi giờ) kiểm tra chương mới mỗi truyện một lần/ngày ở phút ngẫu nhiên
  riêng của truyện (`slot`), có chương mới thì tự tải (`updates.ts` gửi danh sách truyện). Tải chương nào thì chương đó tự phân tích Names + biên tập (`afterDownload`).
- Biên tập / phân tích tên khi chạy nền (`src/core/background.ts`): có việc thì bật `WorkService` (foreground service dataSync, chủ `dl`/`edit`, thông báo có icon app;
  đang chạy thì chỉ cập nhật thông báo) và giữ ưu tiên WebView (`keepAlive`), hết việc thì tắt. Đo trên Redmi: tắt màn hình ~1 phút là JS đứng, chương đã tải không được biên tập;
  nên khi `keepAlive` bật (còn việc biên tập) code Android giữ WebView chạy (`hold` trong `ReaderAudioPlugin.java`: báo cửa sổ đang hiện + resumeTimers mỗi 2 giây) tới khi hết việc,
  và mỗi chương `Downloader` tải xong thì đánh thức JS (`wakeFor`) để nhận chương rồi xếp Names + biên tập. Máy Xiaomi/Redmi/POCO: lần đầu nghe / tải / biên tập cả truyện hỏi một lần rồi mở trang cài đặt pin
  của app (`bgHint.ts`, `openBatterySettings`); Cài đặt → Giọng đọc có nút "Cho phép chạy nền". Hướng dẫn sử dụng (cả hai bản) có mục Chạy nền.
- Hẹn giờ trên đường chạy nền (vòng tải, chờ giữa các lần gọi, lưu cài đặt…) dùng `sleep` / `later` trong `platform.ts`: Android chờ bằng hẹn giờ
  của code Android (`ReaderAudio.sleep`, Handler.postDelayed; như vBook giữ nhịp ở code Android), KHÔNG dùng setTimeout: app ở nền và tắt màn hình thì
  WebView kìm setTimeout / fetch (đo trên Redmi: hẹn 0,3 giây chạy sau 30 giây, vòng tải đứng hẳn) nhưng lời gọi plugin (CapacitorHttp, IndexedDB) vẫn chạy.
  Gemini khi app ở nền gọi kiểu thường qua CapacitorHttp (không SSE bằng fetch). Đã BỎ mẹo báo WebView cửa sổ đang hiện mỗi 3 giây (tốn pin, app bị tắt sau một lúc):
  việc nền dài (tải, kiểm tra chương mới) chạy trong code Android như vBook.
- `capacitor.config.ts` giữ `captureInput: false`: bật thì WebView báo ô nhập là TYPE_NULL, Gboard gửi từng phím thô và không ghép dấu tiếng Việt (Telex/VNI).
- Bản APK (CI artifact `globalbook-release-apk`, `VITE_ADS_TEST` khác '0') GIỐNG HỆT bản AAB (chủ app chọn: giới hạn xuất, kiểm tra chống can thiệp như nhau), chỉ khác: KHÔNG chặn chụp / quay màn hình (`setSecure` trong `guard.ts`), mặc định gói Ultimate không qua Google Play (`initBilling`, `testTier`, máy đã cài đổi một lần `gb.testTierV2`; công tắc đổi gói `TestTierSwitch` vẫn có), ID quảng cáo test (Ultimate không hiện quảng cáo), móc thử `__gbTest` + gỡ lỗi WebView cho CI, chỉ arm64 + x86_64 (Plus/Pro tắt mọi quảng cáo; flow_check bỏ qua các bước quảng cáo khi gói không phải free);
  bản AAB lên Play dùng gói thật và quảng cáo thật.
- Chỉ dùng icon SVG tự vẽ trong `src/ui/icons.tsx`; không thêm thư viện icon.
- Chuỗi giao diện thêm ở cả `src/i18n/vi.ts` và `src/i18n/en.ts` (en được kiểm kiểu theo khoá của vi).
- Trang Hướng dẫn sử dụng có HAI bản riêng trong `src/ui/guideContent.ts` (`GUIDE_VI` ngắn gọn, `GUIDE_EN` giải thích kỹ quy trình Nguyên văn → Convert → Biên tập → bản dịch, API key, xoay key/model); đổi tính năng thì sửa cả hai.
- Phân tích tên (NER) phải cho kết quả GIỐNG HỆT công cụ tham chiếu Quick Translate Me (vbook_lac.py + analyzer.py +
  namehv.py): `src/core/ner/lacCore.ts` (LAC BiGRU-CRF trên từng ký tự, nhân ma trận bằng WebAssembly SIMD
  `scripts/wasm/lac.as.ts` (AssemblyScript, nhúng base64)), `src/core/ner/analyze.ts` (cộng dồn theo thứ tự chương, loại đầu tiên, PhienAm của từ điển QT),
  `src/core/ner/names.ts` (Hán Việt). Không thêm bộ lọc/heuristic riêng vào danh sách ứng viên. Từ trang truyện luôn phân tích cả truyện (chỉ các chương đã tải).
  Ngoại lệ duy nhất (chủ app đồng ý): `splitGuard.ts` bỏ tick sẵn (nên tự lưu tên khi đọc không lưu) các tên dính chữ của từ bên cạnh
  (陈迹站 = 陈迹 + 站在, 向云羊 = 看向 + 云羊): bỏ 1 chữ (tên người: 1–2 chữ, vd. 陈迹策马) ở đầu/cuối còn tên đã biết và phần bỏ đi ghép với chữ kề (hoặc tự nó) thành cụm VietPhrase ở ≥ ½ số chỗ;
  không tách hậu tố địa danh/tổ chức (`SUFFIX`) hay khi tên dài gặp nhiều hơn tên ngắn.
  Cùng file, `markCommonWords` bỏ tick sẵn tên trùng từ thường của VietPhrase (nghĩa VP viết thường, khác âm Hán Việt khi bỏ dấu):
  cả tên là từ thường (策马 = giục ngựa; không xét tên có hậu tố `SUFFIX` hay gặp ≥ 200 lần như 陈迹), tên kết thúc bằng chữ dẫn thoại (朗声道),
  chữ cuối gần như luôn ghép với chữ sau thành từ thường (陈大 + 人, ≥ 80% số chỗ), tên nằm trong thành ngữ ở ≥ ½ số chỗ (獵心喜 trong 見獵心喜, `idioms.ts`); ghi chú `nerCommon`, chung nút lọc với tên dính chữ. Danh sách ứng viên vẫn giữ nguyên, bảng phân tích ghi chú `nerSplit`
  (số "đã có / chưa có" đếm theo mục từ điển giản thể, nên khớp với số tên trong Từ điển riêng)
  và có nút lọc "Chỉ xem tên dính chữ". Bảng phân tích có nút xoá các tên ĐÃ TÍCH đang có trong từ điển riêng (`deleteNames`, hỏi xác nhận);
  không có nút xoá cả từ điển.
- Ví (`src/core/wallet.ts`, `WALLET_KEYS`: kim cương, điểm danh, lượt quảng cáo/xuất/tải, gói) KHÔNG lưu dạng chữ: Preferences chỉ có khối `w`
  mã hoá AES-GCM, khoá từ bí mật của app + mã riêng của máy (`gb.dev`); sửa / chép sang máy khác thì ví về mặc định. Số dạng chữ chỉ nhận
  một lần khi nâng cấp từ bản cũ (dấu `gb.wv` + kv `wallet:v`). File .gbk (thủ công và tự động) được gzip rồi `vault.seal`; file cũ chưa mã hoá
  vẫn khôi phục truyện nhưng bỏ các trường ví.
  Android: khối ví mã hoá bằng khoá Android Keystore (`GuardPlugin.java` `seal/open`, tiền tố `k1:`, dấu `gb.wk`; đã dùng Keystore thì không nhận khối khoá JS).
- Chống can thiệp (`GuardPlugin.java`, `src/core/guard.ts`): root / hook (Frida, Xposed…) / gỡ lỗi / app nhân bản / app bị ký lại (so `CERT_SHA256`
  = khoá tải lên + biến `PLAY_CERT_SHA256`) -> tạm dừng kim cương thưởng (điểm danh, quảng cáo; `rewardsAllowed`), bản APK cũng vậy.
  Gói Plus/Pro chỉ tính giao dịch có chữ ký hợp lệ (`subs`, khoá công khai `PLAY_LICENSE_KEY`). Hai biến đặt ở GitHub Variables/Secrets,
  CI kiểm tra định dạng (bước "Anti-tamper config"); chưa có thì bỏ qua bước kiểm tra tương ứng.
- Mọi thiết bị luôn màn hình dọc, cả APK và AAB (`MainActivity` + `android:screenOrientation="portrait"`; Android 16+ trên màn hình lớn bỏ qua khoá xoay với target SDK 37, không tắt được). Ô nhập link (thêm nguồn, thêm truyện) nhận cả link không có https:// (`normalizeLink`).
- Chặn chụp / quay màn hình (FLAG_SECURE, `useSecureScreen`, trừ bản APK): trình đọc, bảng phân tích tên (`NerSheet`), từ điển tên của truyện (`DictSheet`).
- Tiền trong app là kim cương (không dùng chữ "linh thạch"). Quảng cáo: UMP trước khi khởi tạo AdMob; app open chỉ từ lần mở thứ 2, tối đa 1 lần/5 phút; rewarded +5 kim cương, tối đa 10/ngày (chỉ tải khi bấm xem); xen kẽ (interstitial, secret `ADMOB_INTERSTITIAL`) mỗi 50 lần chuyển chương trong trình đọc (`onChapterChange`, không tính khi đang nghe TTS); nghe TTS (chạy cả nền) đủ 1 giờ thì khi app đang trên màn hình (hoặc lúc quay lại app) tạm dừng giọng đọc, hiện xen kẽ, đóng xong đọc tiếp; đang nghe thì quay lại app không hiện quảng cáo mở app (mỗi lần chỉ một quảng cáo toàn màn hình); không ở lần mở đầu tiên, cách quảng cáo toàn màn hình trước ≥ 4 phút; banner hiện sau quảng cáo mở app, các quảng cáo tải lần lượt không chồng nhau; điểm danh +1/ngày, đủ 30 ngày liên tiếp thưởng ngẫu nhiên 1–100 (`src/core/stones.ts`).
- File EPUB xuất ra (`epubWrite.ts`) phải nhẹ nhất: gộp 20 chương mỗi file xhtml (`PER_FILE`, giảm ~24% so với mỗi chương một file),
  nén mức 6 (mức 9 không nhỏ hơn mà chậm hơn), chương convert theo lô 40 chương (`convertMany`, nhanh ~2,5 lần), ảnh bìa thu về ≤ 600×900 JPEG (`compactCover`); mục lục trỏ `pN.xhtml#cK`, mỗi chương sang trang mới.
- Sắp lại trật tự câu của bản convert (thử nghiệm, KHÔNG dùng AI, `src/core/qt/reorder.ts`, gọi trong `translateLines(…, { reorder })`
  chỉ từ `convertChapter`): đổi chỗ token theo mẫu chữ Hán (在X里 → ở trong X, A的B → B của A, 比, 向X走去, …的时候, 像X一样).
  Bật/tắt chung ở Cài đặt (`qtReorder`, mặc định bật) và theo từng truyện bằng nút trên thanh trình đọc (`story.reorder`, `reorderOn`);
  áp dụng cả cho EPUB (phần convert). Đã thử dùng từ loại của LAC để chặn đảo sai nhưng chặn nhầm nhiều nên bỏ: không dùng LAC ở đây.
- Gói Ultimate (`premium_ultimate`, sản phẩm mua một lần INAPP, 100$, `PLAY_ONCE` trong `env.ts`): không quảng cáo, mở mọi tính năng, không giới hạn (`isPro` gồm ultimate);
  thẻ nền đỏ có tia sét chạy quanh (`Bolts` trong `Premium.tsx`). Không có nút "Quản lý gói đăng ký". Bản APK thử / web dev có công tắc đổi gói (`TestTierSwitch`,
  `setTestTier`, localStorage `gb.testTier`, mặc định Pro).
- Giọng đọc: mặc định là giọng Google (TTS) của máy. Giao diện tiếng Việt: ô chọn giọng (`VoicePicker` trong `AiVoices.tsx`, dùng ở Cài đặt và trình đọc)
  chỉ có "Giọng mặc định của máy" + 10 giọng tiếng Việt mới (gói Pro; `aiVoicesShown`); giao diện ngôn ngữ khác chỉ có các giọng Google của máy, không nhắc giọng mới
  (kể cả quyền lợi Premium `proF6` và hướng dẫn tiếng Anh). Giọng mới = KorvaTTS (dogenthq/KorvaTTS, Apache-2.0) chạy bằng ONNX Runtime Android (MIT),
  ĐỌC THẲNG ra AudioTrack, KHÔNG tạo file âm thanh. Phần chạy (ONNX Runtime + `voice/KorvaTts.java`, `voice/AiSpeaker.java`) ĐÓNG THẲNG trong app
  (chủ app chọn: đơn giản nhất, app trên Play nặng thêm ~14 MB; đã bỏ mô-đun Play Feature Delivery `android/voice/`); `VoiceModule` chỉ còn tạo bộ đọc / giải phóng model.
  Chính sách Play: KHÔNG tự tải mã chạy (.so/dex) từ nơi khác (model là dữ liệu). Manifest bỏ `ai.onnxruntime.TelemetryInitializer`; crash_check kiểm tra cả APK và AAB có ONNX Runtime,
  AAB giữ đủ armeabi-v7a; flow_check tải model, nạp, đọc thử (app tắt = build thất bại). APK thử (`-PslimApk=true`) chỉ arm64-v8a + x86_64, thư viện nén `useLegacyPackaging`.
  Gói Pro / Ultimate (giao diện tiếng Việt) TỰ tải không hỏi khi có Wi-Fi, sau khi có từ điển (`initAutoVoices`); chọn giọng mới khi chưa có thì tải luôn: model về `files/korva` (`VoiceStore.java`, `src/core/voices.ts`):
  korva.zip fp32 trong gói GitHub (nguồn chính), Hugging Face, Drive (dự phòng); KHÔNG dùng bản int8 (chậm ~10 lần). Mặc định chất lượng "Cân bằng" (8 bước khử nhiễu, chủ app chọn; máy đã cài đổi một lần, `ttsAiStepsV`), ONNX Runtime 4 luồng (`setIntraOpNumThreads`, máy ít nhân hơn thì bằng số nhân); `AiSpeaker` tổng hợp sẵn 3 câu kế và tự giảm số bước (16 → 8 → 4 → 2) khi máy tổng hợp không kịp tốc độ đọc (đo thời gian tổng hợp / độ dài âm thanh, giữ ≤ 70%; số đo lưu trên máy `gb_ai`, chưa có thì câu đầu ≤ 4 bước; Redmi: 16 bước = 1,8 lần thời gian đọc, 4 bước ≈ 0,5), log thẻ `GbAi` (`synth … rtf=`, `gap`), để đọc 2x không ngắt quãng;
  lỗi 3 lần liền thì quay về giọng của máy.
- Thư viện: danh sách theo hàng (ảnh nhỏ, tên, tác giả, tình trạng, trạng thái biên tập, số chương), bộ lọc Tất cả / Đang ra / Đã full / Từ máy / Đã biên tập / Chưa biên tập (`storyGroup`, `edState`: đã biên tập = `editedCount` ≥ 20 chương, còn lại chưa biên tập (đếm thật từ danh sách chương: `recountEdited` khi lưu bản biên tập, bản cũ đếm sai được sửa một lần `fixEditedCounts`, kv `edcount2`), chỉ truyện Trung; `gb.libFilter`);
  xếp theo lần mở đọc gần nhất (`readAt`, `byRecent` trong `db.ts`; truyện cũ chưa có `readAt` xếp sau theo lúc thêm `createdAt`, KHÔNG theo `updatedAt` vì việc nền như biên tập / chương mới đổi `updatedAt`); thẻ "Đọc tiếp" = truyện mở trình đọc gần nhất (`openedAt`, chỉ `Reader` đặt; bản cũ suy từ `readAt` khác lúc thêm truyện), ghi SỐ CHƯƠNG thật (`Story.lastNumber`, `Chapter.number`; bản cũ đọc mục lục) chứ không phải vị trí trong mục lục (mục lục có chương thông báo / chương phụ không số thì vị trí lệch số chương); trang truyện ghi "Đọc tiếp chương X" + tên chương (`continueAt`, chương tìm theo `idx`);
  Thống kê (menu thanh trên → "Thống kê", `Stats.tsx`, `src/core/stats.ts`, kv `stat:<id>`): tổng thời gian đọc + nghe (cả khi tắt màn hình; đọc và nghe cùng lúc tính một lần) và số chương đã đọc x/y của từng truyện; xem được với gói Plus / Pro / Ultimate (gói miễn phí thấy thẻ khoá + nút xem gói), app vẫn ghi cho gói miễn phí; truyện đọc từ trước khi có thống kê: các chương tới chương đang đọc tính là đã đọc (một lần, `stat:init`);
  tình trạng lấy từ trang nguồn (`status` của adapter), truyện đang ra kiểm tra lại mỗi 7 ngày (`fillStatuses`). Trang truyện: một nút Tải xuống (truyện nhập từ máy: Biên tập cả truyện) với số chương x/y của từng bước.
- Mẫu xoá rác chung thêm từ repo: `tools/junk_rules.json` → CI (`scripts/junk-append.mjs`, configAppend) thêm vào `regex_rules.json` trên Drive, mẫu đã có thì bỏ qua.
- Gói Plus/Pro có huy hiệu PLUS/PRO trên thanh trên (thư viện, màn chọn chế độ; `TierBadge.tsx`). Bản web dev (`npm run dev`) chạy gói Pro
  (`initBilling`); bản web xin `navigator.storage.persist()` để trình duyệt không tự xoá dữ liệu.
- Xuất EPUB / xuất danh sách tên (lượt ĐẾM RIÊNG từng loại: `exportMonth/exportCount` và `dictMonth/dictCount`, `unlockExport(feature, 'epub'|'dict')` trong `src/ui/Unlock.tsx`):
  mỗi loại Plus 5 lần/tháng, Pro 30 lần/tháng (miễn phí); gói miễn phí 3 lần/tháng, mỗi lần 500 kim cương. Hết lượt thì không xuất.
  File TXT danh sách tên mỗi dòng `chữ Hán=Hán Việt|pinyin` (`exportNames`; tên chưa có pinyin thì `chữ Hán=Hán Việt`).
  Premium Plus/Pro tắt toàn bộ quảng cáo và mở giao diện tối (`setTheme` trong `src/ui/Unlock.tsx`).
- Tải chương (`src/core/download.ts`, `src/ui/Downloads.tsx`): chỉ tải khi người dùng bấm "Tải xuống" ở trang truyện (truyện online).
  Lượt tải mỗi ngày (`DL_LIMIT`): miễn phí 100 chương, Plus 250, Pro không giới hạn; Free/Plus mua thêm 1 kim cương = 1 chương (`buyDownloads`,
  `dlBonus` giữ tới khi dùng hết); hết lượt thì các truyện tạm dừng (`limit`), mua thêm / sang ngày mới thì tải tiếp. Hàng tải theo truyện:
  Free/Plus 1 truyện một lúc, Pro 3 (`dlParallel`), truyện khác chờ theo thứ tự; danh sách lưu kv `dl:queue`, mở lại app thì tải tiếp.
  Menu thanh trên → "Tải xuống": lượt tải hôm nay, nút mua, các truyện đang tải/chờ (huỷ được). Mỗi chương cách nhau ngẫu nhiên 3–5 giây
  cho mọi nguồn (`DELAY` trong `download.ts`; adapter có thể đặt `dlDelay` riêng, hiện không trang nào đặt); dòng trạng thái có ước lượng
  thời gian còn lại (`dlEta`: tốc độ đo được sau ≥ 3 chương, chưa đủ thì khoảng chờ trung bình + 2 giây); chương lỗi thử lại một lượt rồi bỏ qua. Không có nút tải từng chương
  trong mục lục; chương đọc (hoặc biên tập) vẫn được lưu luôn trên máy (`ensureSource` mặc định `save=true`, không tính lượt tải).
  Xuất EPUB và phân tích/xuất tên chỉ dùng chương đã tải, không tự tải thêm.
- Nhập truyện từ máy (EPUB/TXT): luôn chuẩn hoá đoạn (`cleanLines` trong `text.ts`): mỗi đoạn một dòng, bỏ ký tự vô hình / dòng trống,
  nên các đoạn luôn cách nhau đúng một dòng.
- Đọc online: nguồn là TRANG WEB người dùng thêm bằng link (ban đầu rỗng, lưu IndexedDB `online:sources`, `src/core/web/sources.ts`).
  App tự lấy dữ liệu từ trang (cách làm giống plugin vBook, nhưng viết trong app): mỗi trang một SiteAdapter trong `src/core/web/`
  (hiện có `sto9Site.ts`, `shuba69Site.ts`, `twkanSite.ts`, `ixdzsSite.ts` (ixdzs.tw phồn thể + ixdzs8.com giản thể, cùng mẫu trang), `sto55Site.ts` (WebView, quảng cáo chèn giữa dòng bị bỏ theo cụm), `xbanxiaSite.ts`, `piaotiaSite.ts` (ptwxz.com → piaotia.com, GBK, tìm kiếm mã hoá GBK `gbk.ts`), `lwxsSite.ts` (ilwxs.com, không có tìm kiếm: ô tìm kiếm của trang lỗi 500), `kanunu8Site.ts` (GBK, id truyện là đường dẫn, không có tìm kiếm); trang không có tìm kiếm đặt `noSearch` để ẩn ô tìm kiếm; trang HTTP thường đọc qua `fetchDoc.ts` (`httpRequest` có `charset` cho GBK); phần chung của mẫu trang trong `jieqi.ts` (danh sách `itemsOf`, mục lục `tocLinks`, ô nhãn `labeled`, phân trang `hasNextPage`/`hasNextArrow`); mọi adapter dựng bằng khung `makeSite` (`makeSite.ts`: trang chỉ khai báo idOf/bookUrl/list/search/bookDoc/info/toc/chapter, khung lo detail/book/intro/bookId); thêm trang mới = viết adapter bằng `makeSite` + thêm vào `ADAPTERS` ở `sites.ts`. Không thêm: uuread.tw (mã hoá link chương và nội dung bằng script để chặn đọc tự động), hetushu.com (Cloudflare chặn cả lúc khảo sát), piaotian.com (tên miền nay chuyển sang trang 18+), shubaow.net (khách chỉ đọc được vài chương, còn lại bắt đăng ký / mua thời gian đọc));
  link trang chưa có adapter thì báo chưa hỗ trợ. Adapter lo cả duyệt lẫn truyện trong thư viện (book/toc/chapter), `library.ts` gọi qua `siteFor(url)`.
  Trang có Cloudflare (69shuba, twkan) và trang chặn yêu cầu không phải trình duyệt (ixdzs, sto55, trả 403; tải chương cách 2–4 giây) đọc bằng WebView thật (`web/webpage.ts` + `WebPagePlugin.java`, chỉ Android): chạy ẩn, khi trang đòi xác minh
  thì hiện toàn màn hình để NGƯỜI DÙNG tự xác minh — khi đọc không tự hiện: trình đọc báo và có nút "Xác minh" (`interactive`),
  duyệt trang nguồn thì hiện;
  việc chạy nền (tải, biên tập, phân tích tên) gặp xác minh thì dừng (`ChallengeError`), tạm nghỉ 10 phút với trang đó; người dùng xác minh xong một trang của tên miền đó (trình đọc / duyệt) thì hàng tải đang nghỉ tải tiếp ngay (`Downloader.resumeHost`, gọi từ `WebPagePlugin` khi trang đã hiện cho người dùng). Trang gửi form (tìm kiếm 69shuba, POST) phải xác minh mới vào thì gửi lại một lần sau khi xác minh (`loadPage` ở `src/engine/webpage.ts`), vì trang tải lại sau xác minh mất form. Bộ chạy script có 2 luồng cho việc người dùng đang chờ + 1 luồng riêng cho việc nền (`bg`: `status`, chương lấy cho biên tập nền; `EnginePlugin`), để việc nền không làm mở chi tiết truyện quay mãi; chi tiết truyện lỗi thì tự thử lại một lần và có nút Thử lại. WebView mở từng trang một; chương lấy cho việc nền (`ensureSource(..., background)`, `markBackground`) xếp sau mọi trang người dùng đang chờ. Không tự nhấp, không giả lập, không lách lớp kiểm tra.
  Hiển thị bằng giao diện app (lưới nguồn như tủ sách, tab/thể loại/tìm kiếm, chạm truyện -> chỉ nút "Thêm vào thư viện"),
  chữ tiếng Trung dịch bằng bộ QT trên máy (`web/vi.ts`; tìm kiếm tiếng Việt được dịch ngược sang chữ Hán bằng từ điển QT, `zhQuery`).
  Bản web dev không có WebView: thử adapter bằng HTML thật qua `window.__gbPageStub(url, opts)` (chỉ khi DEV, `webpage.ts`).
  Preact 11: số trong `style` không tự thêm px, dùng chuỗi ('12px').
- Nguồn tài nguyên mặc định: gói mã hoá trên GitHub (repo công khai lequang0996/fwsandroid, `global-book/_res`, thư mục `_` nên Pages không xuất bản):
  `src/core/pack.ts` (AES-GCM, khoá cố định K^X, phần ≤ 19 MiB, `manifest.bin` mã hoá chứa danh sách file + cấu hình đã bỏ API key), tải từ raw.githubusercontent,
  lỗi thì jsDelivr; không đọc được gói thì Apps Script + Drive (dự phòng). Đóng gói / cập nhật bằng `node scripts/publish-res.mjs` trên máy dev
  (`--cfg` cấu hình đã có trên máy khi thư mục cấu hình Drive không công khai, `--keep` mốc phiên bản để máy đã cài không tải lại). Apps Script còn dùng cho
  góp ý / báo cáo (email) và làm nguồn dự phòng. `hachimi.zip` trong gói có thêm `ort.wasm` (onnxruntime-web): app KHÔNG đóng file .wasm 15 MB
  (plugin `gb-drop-ort-wasm` trong `vite.config.ts`), `mt.worker.ts` nạp bằng `wasmBinary` (blob `mt:wasm`; chưa có thì tải một lần từ jsDelivr npm).
  Dung lượng app: chỉ ABI arm64-v8a, armeabi-v7a, x86_64 (`abiFilters`).
- Tải tài nguyên (`syncResources` trong `resources.ts`): config và manifest hỏi cùng lúc; mọi file (từ điển + model NER) tải song song (`DL_PARALLEL` = 4,
  mỗi file Drive chờ 1–2 giây mới có byte đầu), nạp vào máy lần lượt khi tải xong; màn chờ/trang Tài nguyên/thư viện hiện "Đã tải x / y MB" (`resPercent`, `fmtMB`).
- Dữ liệu tải về (từ điển QT, model NER) được mã hoá AES-GCM khi lưu (`src/core/vault.ts`: `seal`/`unseal*`, khoá dẫn xuất từ bí mật
  CỐ ĐỊNH trong `vault.ts`, không được đổi theo bản build, nếu không bản cập nhật không đọc được dữ liệu); mọi chỗ đọc phải giải mã;
  không giải mã được (`vaultOk`) thì app tự tải lại. Đổi định dạng thì tăng `VAULT_VER` trong `resources.ts` (app tải lại và mã hoá lại).
- Không dùng thư viện GPL (đã bỏ giọng Piper/espeak-ng); đọc truyện dùng giọng TTS của máy, gói Pro thêm giọng tiếng Việt mới KorvaTTS (Apache-2.0, không cần espeak: tự chuẩn hoá chữ tiếng Việt).
- Font giao diện và nội dung truyện: Itim (OFL, đóng gói qua @fontsource/itim, có tiếng Việt) thay Comic Sans MS (có bản quyền, không đóng gói). Nền doodle tự vẽ: `src/assets/doodle.js`.

## Cấu trúc
- `src/core/`: logic (db IndexedDB, settings, text/heading, qt/ engine + dict, postprocess, gemini, editor, queue,
  library, sto9, epub, resources, ner/, tts, ads, billing, update, remote, env)
- `src/workers/`: `resources.worker.ts` (nhập từ điển + model NER: analyzer.zip hoặc file rời), `lac.worker.ts` (suy luận LAC BiGRU-CRF)
- `src/ui/`: Hub (màn chọn chế độ đọc, hiện đầu tiên mỗi lần mở app và khi bấm icon nhà: Tiểu thuyết = app hiện tại; Manga TTS, Đọc tài liệu & văn bản đang phát triển), App (rail ≥900px, tabbar dưới: Thư viện, Online, Cài đặt; Kim cương/Premium/Hướng dẫn/Đánh giá/Ứng dụng khác trong menu ở thanh trên), Library, Story, Reader, Settings, Premium, Onboarding (chọn ngôn ngữ, giới thiệu, hướng dẫn), kit, icons
- `src/assets/default-config/`: cấu hình mặc định (bị ghi đè bởi bản trên Drive); `src/assets/pinyin.json`
- `server/apps-script/`: proxy Drive (chỉ tài nguyên + cấu hình + góp ý, không có truyện) + hướng dẫn cài đặt (`HUONG-DAN.md`)
- `docs/privacy-policy.html` (GitHub Pages; app không mở trình duyệt mà tải trang về, làm sạch, hiện ở trang `policy` (`src/ui/Policy.tsx`,
  `src/core/policy.ts`: địa chỉ niêm phong XOR, bản lưu mã hoá `vault.seal` ở kv `policy:v1`, không có mạng thì dùng bản đã lưu)), `store/` ảnh Play, `README.md` mô tả Play VI/EN (mỗi bản < 4000 ký tự)
- Android: R8 + shrinkResources bật ở release; AdMob App ID qua `-PadmobAppId`; ký qua biến môi trường `GB_KEYSTORE_*`
  hoặc `android/keystore.properties`; `-PgbVersionCode`/`-PgbVersionName`.

## Gói Play
`premium_plus` và `premium_pro`, base plan `monthly` (`PLAY_PRODUCTS` trong `src/core/env.ts`); `premium_ultimate` sản phẩm mua một lần (`PLAY_ONCE`).
