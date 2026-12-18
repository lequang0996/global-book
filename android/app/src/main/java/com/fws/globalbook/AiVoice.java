package com.fws.globalbook;

/**
 * Giọng đọc AI (gói Pro). Phần chạy model (ONNX Runtime + KorvaTTS) nằm trong mô-đun tải theo nhu cầu `voice`
 * (Play Feature Delivery), không nằm trong app cài từ Play: {@link VoiceModule#create} nạp lớp com.fws.globalbook.voice.AiSpeaker.
 */
public interface AiVoice {
    interface Done {
        /** đọc xong câu (ok=false: lỗi tổng hợp) */
        void done(String id, boolean ok);
    }

    /** Đọc thẳng ra loa (không tạo file âm thanh); `next` = các câu kế tiếp (theo thứ tự, có thể null) để tổng hợp trước. */
    void speak(String text, String[] next, String voice, float speed, int steps, String id, Done cb);

    void stop();

    /** Bỏ hẳn: giải phóng AudioTrack và model (trả bộ nhớ). */
    void shutdown();
}
