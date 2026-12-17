package com.fws.globalbook;

import android.content.Context;
import android.util.Log;
import com.fws.globalbook.voice.AiSpeaker;
import com.fws.globalbook.voice.KorvaTts;
import com.getcapacitor.JSObject;

/**
 * Giọng đọc mới (ONNX Runtime + KorvaTTS) đóng thẳng trong app (chủ app chọn: đơn giản nhất, app trên Play nặng thêm ~14 MB).
 * Không còn mô-đun Play tải theo nhu cầu; model (dữ liệu, không phải mã chạy) vẫn tải sau (`VoiceStore`).
 */
public final class VoiceModule {
    private static final String TAG = "GbVoice";

    interface Progress {
        void on(JSObject p);
    }

    private VoiceModule() {}

    public static boolean installed(Context c) {
        return true;
    }

    /** Tạo bộ đọc AI (null nếu không nạp được ONNX Runtime). */
    static AiVoice create(Context c) {
        try {
            return new AiSpeaker(c.getApplicationContext());
        } catch (Throwable t) {
            Log.w(TAG, "load voice", t);
            return null;
        }
    }

    /** Giải phóng model đang nạp (gỡ / tải lại model). */
    static void releaseModel(Context c) {
        try {
            KorvaTts.release();
        } catch (Throwable ignored) {
        }
    }

    /** Mã chạy đã có sẵn trong app: xong ngay. */
    static void install(Context c, Progress cb) {
        JSObject p = new JSObject();
        p.put("done", true);
        cb.on(p);
    }
}
