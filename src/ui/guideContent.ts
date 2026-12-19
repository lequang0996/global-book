/**
 * Nội dung trang Hướng dẫn sử dụng: MỖI NGÔN NGỮ MỘT BẢN RIÊNG (không dịch 1-1).
 * Bản tiếng Việt ngắn gọn; bản tiếng Anh giải thích kỹ quy trình (người đọc tiếng Anh đọc qua bản dịch Gemini từ bản tiếng Việt).
 * Đổi tính năng thì sửa cả hai bản.
 */
import type { IconName } from './icons';

export interface GuideSection {
  icon: IconName;
  title: string;
  /** đoạn văn */
  text?: string;
  /** các bước / ý, hiện dạng danh sách */
  steps?: string[];
}

export const GUIDE_VI: GuideSection[] = [
  {
    icon: 'home',
    title: 'Chọn chế độ đọc',
    text: 'Mỗi lần mở app sẽ hiện màn "Bạn muốn đọc gì?". Chọn Tiểu thuyết để vào thư viện truyện chữ (Manga TTS và Đọc tài liệu đang phát triển). Bấm icon ngôi nhà ở góc trái để quay lại màn này.',
  },
  {
    icon: 'plus',
    title: 'Thêm truyện',
    steps: [
      'Tab Online: thêm trang truyện bằng link, duyệt/tìm truyện, chạm truyện → "Thêm vào thư viện".',
      'Hoặc bấm "+" để nhập file EPUB/TXT. App tự nhận diện truyện Trung/Việt và tách chương. Chỉ truyện tiếng Trung có bản Biên tập và bản dịch; truyện ngôn ngữ khác đọc nguyên bản.',
    ],
  },
  {
    icon: 'book',
    title: 'Convert, biên tập và nguyên văn',
    steps: [
      'Convert: bộ từ điển trên máy dịch thô tức thì, không cần mạng.',
      'Biên tập: AI chuyên dụng chạy ngay trên điện thoại dịch nguyên văn thành văn mượt, giữ đúng tên riêng trong từ điển của truyện. Không cần mạng hay API key, không bị quá tải. Khi bạn đọc, app tự biên tập chương đang đọc và 2 chương tiếp theo (chương đã tải), mỗi lần một chương. Menu thanh trên → Biên tập xem tiến độ, thời gian còn lại, huỷ.',
      'Chữ biên tập chưa đúng: bôi đen ở tab Biên tập → "Sửa", nhập chữ đúng. Chỗ sửa chỉ lưu trên máy và áp cho mọi chương; xem/xoá ở nút xoá rác trên thanh trên.',
      'Cấu hình máy: tối thiểu RAM 3 GB (khoảng 1–2 phút mỗi chương); nên dùng chip từ 2021, RAM 6 GB (20–40 giây mỗi chương). Xem ở Cài đặt → Tài nguyên dịch.',
      'Đổi giữa Nguyên văn / Convert / Biên tập bằng nút ở góc trên của trình đọc.',
    ],
  },
  {
    icon: 'userSearch',
    title: 'Tên riêng',
    text: 'Tên riêng của chương đang đọc và chương sau được phân tích trên máy (Hán Việt + Pinyin). Nút 👤 trên trình đọc để xem tên của chương. Nút "Tải xuống" ở trang truyện làm cả 3 bước cho từng chương: tải về máy → phân tích Names (tự lưu tên mới vào từ điển riêng) → biên tập; chương đã tải thì chỉ phân tích Names và biên tập. Nút ghi số chương x/y của từng bước. Mỗi chương tải cách nhau 3–5 giây, tải xong lần đầu thì tự tải lại các chương lỗi một lần: gói miễn phí 100 chương/ngày, Plus 250, Pro không giới hạn; mua thêm 1 kim cương = 1 chương. Truyện nhập từ máy dùng nút "Biên tập cả truyện" (phân tích Names + biên tập). Tên có thể dính chữ hoặc trùng từ thường không được tự lưu: xem và tự thêm ở Từ điển riêng của truyện → "tên bỏ qua". Menu thanh trên → Tải xuống xem tiến độ cả 3 bước của các truyện (Pro tải 3 truyện cùng lúc). Gói Pro: mỗi truyện tự kiểm tra chương mới một lần mỗi ngày (mỗi truyện một giờ khác nhau), có chương mới thì tự tải. Menu thanh trên → Thống kê (gói Plus, Pro, Ultimate): tổng thời gian đọc và nghe của từng truyện, số chương đã đọc. Thành ngữ (見獵心喜…) được AI dịch cả cụm, không bị Names nhận nhầm là tên.',
  },
  {
    icon: 'speaker',
    title: 'Nghe truyện',
    text: 'Bấm Nghe để đọc bằng giọng của máy, câu đang đọc được tô sáng và tự sang chương sau. Có thể tắt màn hình hoặc mở app khác; điều khiển ở thanh thông báo, màn hình khoá hoặc nút tai nghe. Tắt app khi đang nghe thì lần sau nghe tiếp đúng câu đó. Giọng mặc định là giọng Google có sẵn trên máy. Gói Pro thêm 10 giọng tiếng Việt mới (5 nữ, 5 nam) chạy ngay trên máy: Có gói là app tự tải khi có Wi-Fi (khoảng 370 MB), rồi chọn ở Cài đặt → Giọng đọc.',
  },
  {
    icon: 'gauge',
    title: 'Chạy nền (nghe, tải, biên tập)',
    steps: [
      'Khi nghe, tải chương hoặc biên tập, app hiện một thông báo để tiếp tục chạy lúc tắt màn hình. Cho phép app gửi thông báo khi được hỏi.',
      'Máy Xiaomi / Redmi / POCO hay tự dừng app chạy nền: vào Cài đặt của app → Giọng đọc → "Cho phép chạy nền (cài đặt pin)", chọn Tiết kiệm pin → Không hạn chế, và bật Tự khởi chạy nếu có.',
      'Máy hãng khác (Samsung, Oppo, Vivo…): vào Cài đặt điện thoại → Ứng dụng → Global Book → Pin, chọn Không hạn chế / Cho phép chạy nền.',
    ],
  },
  {
    icon: 'globe',
    title: 'Đọc bằng ngôn ngữ khác',
    text: 'Cài đặt → Ngôn ngữ đọc: chọn English, Español, 日本語… Mỗi chương được Gemini dịch từ bản biên tập tiếng Việt và chỉ lưu trên máy.',
  },
  {
    icon: 'gem',
    title: 'Kim cương & Premium',
    text: 'Xem quảng cáo để nhận kim cương (tối đa 10 lần/ngày), điểm danh mỗi ngày. Gói Plus/Pro bỏ toàn bộ quảng cáo. Gói Ultimate mua một lần: không quảng cáo, mở khoá mọi tính năng, dùng không giới hạn mãi mãi.',
  },
  {
    icon: 'mail',
    title: 'Góp ý',
    text: 'Menu ở góc phải → Góp ý: gửi tối đa 3000 từ kèm 3 ảnh thẳng đến nhà phát triển. Thấy nội dung AI không phù hợp: ở tab Biên tập bấm "Báo cáo nội dung" cuối chương hoặc bôi đen đoạn đó → "Báo cáo".',
  },
];

export const GUIDE_EN: GuideSection[] = [
  {
    icon: 'home',
    title: 'Start: choose what to read',
    text: 'Every time the app opens you see "What do you want to read?". Tap Novels to enter your library of web novels (Manga TTS and Documents & text are coming soon). The house icon at the top left always brings you back to this screen.',
  },
  {
    icon: 'book',
    title: 'How the app turns a Chinese novel into your language',
    text: 'Most stories are Chinese web novels. Each chapter goes through up to four versions, and you can switch between them at any time with the button at the top left of the reader:',
    steps: [
      'Original: the Chinese text exactly as published.',
      'Convert: an instant, rough Vietnamese version made on your phone by a built-in dictionary. It works offline but reads like a word-for-word draft.',
      'Edit: smooth, natural Vietnamese. For Chinese stories this is made on your phone by a dedicated AI, a small translation model downloaded with the other resources (about 50 MB): no internet, no API key, names follow the story dictionary. Stories in other languages are read as they are. Edited chapters are saved only on your device. Select text in the Edit tab → "Fix" to correct a phrase everywhere (stored only on this device).',
      'Your language (English, Español, 日本語…): Gemini translates the edited Vietnamese version into the language you chose. This is the version you normally read. It is stored only on your device.',
    ],
  },
  {
    icon: 'globe',
    title: 'Step 1 · Choose your reading language',
    steps: [
      'Open Settings → Reading → Reading language.',
      'By default it follows the app language (English). You can pick English, Español, Português, Français, Deutsch, Italiano, Русский, Bahasa Indonesia, ไทย, 日本語 or 한국어. Choose Tiếng Việt to read the Vietnamese edit directly.',
      'Character and place names are written in Pinyin (for example Lin Feng) in Latin-script languages, and kept consistent across chapters.',
    ],
  },
  {
    icon: 'sparkles',
    title: 'Step 2 · Add a free Gemini API key (required)',
    text: 'Editing and translating are done by Google Gemini with your own key, so the app has no AI costs for you.',
    steps: [
      'Go to aistudio.google.com/apikey and sign in with a Google account.',
      'Tap "Create API key" and copy the key (it starts with AIza).',
      'In the app: Settings → Editing & translation → paste the key. You can paste several keys, one per line; one Google account can create keys in up to 10 projects.',
      'Each key has a free daily quota (it resets at midnight Pacific time). The app keeps using one key until its quota runs out, then moves to the next key. When every key has run out for one Gemini model, it moves to the next model. Translation uses Gemini Flash Lite models (3.5, then 3.1).',
      'If you open the translation without a key, the app explains why and takes you to the key field.',
    ],
  },
  {
    icon: 'plus',
    title: 'Step 3 · Add a story',
    steps: [
      'Online tab: tap "+" and paste the link of a supported novel website. The site appears as a tile; open it to browse its tabs and genres or search.',
      'Story titles and blurbs on these pages are shown in Vietnamese (made by the Convert dictionary). You can search in Vietnamese or Chinese.',
      'Tap a story, then "Add to library".',
      'You can also tap "+" in the Library to import your own EPUB/TXT file. Imported Chinese files can be edited and translated for free, just like online stories; files in other languages are read as they are (editing and translation work only for Chinese stories, because every translation is made from the Vietnamese edit).',
    ],
  },
  {
    icon: 'list',
    title: 'Step 4 · Read',
    steps: [
      'Open the story and tap a chapter. The reader opens in your language.',
      'The first time a chapter is opened, the dedicated AI first edits it in Vietnamese on your phone and then Gemini translates it. This usually takes 1–2 minutes; you can read the Convert version meanwhile.',
      'While you read, the app edits and translates the chapter you are on and the next 2 chapters in the background (only chapters already downloaded), so they are ready when you get there.',
      'Not happy with a chapter? Use "Re-edit this chapter" in the reader.',
      'Some websites protect their pages with a human check. If the reader shows "Verify", tap it and complete the check yourself; background work on that site pauses until you do.',
      'Translations take space on your device. Remove them in Settings → Delete saved translations.',
    ],
  },
  {
    icon: 'userSearch',
    title: 'Names and downloads',
    steps: [
      'Names in the chapter you read and the next one are analysed on your device. The 👤 button in the reader lists them.',
      '"Download" on a story page does three steps for every chapter: it downloads the chapter, analyses its names (new names are saved to the story dictionary by themselves) and then edits it. Chapters you already downloaded are only analysed and edited. The button shows x/y chapters for each step.',
      'Downloads go one chapter every 3–5 seconds; the Downloads list shows about how long is left. When the first pass ends, chapters that failed are tried once more. Free: 100 chapters a day, Plus: 250, Pro: unlimited. Out of downloads? Buy more at 1 diamond per chapter. Stories imported from a file use "Edit whole story" (names + editing).',
      '"Translate whole story" on a story page: pick a language and Gemini translates the Vietnamese edit of every chapter you have on the device (chapters not edited yet are edited first). It needs your Gemini API key; the bar shows x/y chapters translated.',
      'Names that may be glued to a neighbouring word or that match a common word are not saved by themselves: open the story dictionary → "skipped names" to review them and add the right ones.',
      'Menu → Downloads shows all three steps for every story. Free and Plus download one story at a time (the others wait in order); Pro downloads three at once. Downloaded chapters can be read offline and exported as EPUB.',
      'Menu → Statistics (Plus, Pro, Ultimate) shows how long you have read and listened to each story and how many chapters you have read. It is recorded on this device only, also before you upgrade.',
    ],
  },
  {
    icon: 'speaker',
    title: 'Listen',
    steps: [
      'Tap Listen in the reader. The app reads the version on screen with your phone\'s voice for that language and highlights the current sentence.',
      'If there is no voice for your language, install one in Android Settings → Text-to-speech.',
      'Playback continues with the screen off or in other apps, and moves on to the next chapter by itself. Control it from the notification, the lock screen or your headphone buttons.',
      'If you close the app while listening, the next time you listen it picks up at the same sentence.',
      'Listening uses the Google voices already on your phone, for every language. Pick a voice in Settings → Voice.',
    ],
  },
  {
    icon: 'gauge',
    title: 'Background work (listening, downloads, editing)',
    steps: [
      'While listening, downloading chapters or editing, the app shows a notification so it can keep running with the screen off. Allow notifications when asked.',
      'Xiaomi / Redmi / POCO phones often stop apps in the background: open the app\'s Settings → Voice → "Allow background activity (battery)", set Battery saver → No restrictions, and turn on Autostart if you see it.',
      'Other brands (Samsung, Oppo, Vivo…): open phone Settings → Apps → Global Book → Battery and choose Unrestricted / Allow background activity.',
    ],
  },
  {
    icon: 'gem',
    title: 'Diamonds & Premium',
    steps: [
      'Earn diamonds by watching an ad (up to 10 a day) and by checking in daily. Diamonds pay for extra EPUB/name exports.',
      'Premium Plus and Pro remove all ads and unlock dark mode and backups. Pro also checks every story for new chapters once a day (each story at its own time) and downloads them by itself.',
      'Ultimate is a one-time purchase: no ads, every feature unlocked, no limits, for good.',
    ],
  },
  {
    icon: 'mail',
    title: 'Feedback',
    text: 'Menu (top right) → Feedback: send up to 3000 words and 3 screenshots straight to the developer. Add your email if you want a reply. Edited and translated text is written by AI: if you see something offensive or inappropriate, tap "Report content" at the end of the chapter in the Edit or translation tab, or select the text and tap "Report". The report (story, chapter, reason and the selected text) goes to the developer for review.',
  },
];
