package com.fws.globalbook;

import android.content.Context;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.google.android.play.core.splitcompat.SplitCompat;
import com.google.android.play.core.splitinstall.SplitInstallManager;
import com.google.android.play.core.splitinstall.SplitInstallManagerFactory;
import com.google.android.play.core.splitinstall.SplitInstallRequest;
import com.google.android.play.core.splitinstall.SplitInstallStateUpdatedListener;
import com.google.android.play.core.splitinstall.model.SplitInstallSessionStatus;

/**
 * Mô-đun `voice` (ONNX Runtime + KorvaTTS) tải theo nhu cầu qua Google Play (Play Feature Delivery): app cài từ Play không chứa nó,
 * chỉ tải (đúng loại CPU của máy) khi người dùng Pro bật giọng AI. APK thử (cài tay) đóng sẵn mã này trong app (`voiceInBase`).
 * Không tự tải mã chạy (.so) từ nơi khác ngoài Google Play (chính sách Play). Lớp trong mô-đun nạp bằng tên sau SplitCompat.install.
 */
public final class VoiceModule {
    static final String NAME = "voice";
    private static final String TAG = "GbVoice";

    interface Progress {
        void on(JSObject p);
    }

    private VoiceModule() {}

    /** APK thử đóng sẵn mã giọng đọc (-PvoiceInBase=true) / mô-đun đã cài và nạp: lớp có ngay. */
    private static boolean inBase() {
        try {
            Class.forName("com.fws.globalbook.voice.AiSpeaker", false, VoiceModule.class.getClassLoader());
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    public static boolean installed(Context c) {
        if (inBase()) return true;
        try {
            return SplitInstallManagerFactory.create(c).getInstalledModules().contains(NAME);
        } catch (Throwable t) {
            return false;
        }
    }

    /** Tạo bộ đọc AI (null nếu mô-đun chưa cài / không nạp được). */
    static AiVoice create(Context c) {
        if (!installed(c)) return null;
        try {
            SplitCompat.install(c.getApplicationContext());
            return (AiVoice) Class.forName("com.fws.globalbook.voice.AiSpeaker").getConstructor(Context.class).newInstance(c.getApplicationContext());
        } catch (Throwable t) {
            Log.w(TAG, "load voice module", t);
            return null;
        }
    }

    /** Giải phóng model đang nạp (gỡ / tải lại model). */
    static void releaseModel(Context c) {
        if (!installed(c)) return;
        try {
            SplitCompat.install(c.getApplicationContext());
            Class.forName("com.fws.globalbook.voice.KorvaTts").getMethod("release").invoke(null);
        } catch (Throwable ignored) {
        }
    }

    private static SplitInstallStateUpdatedListener listener;

    /** Nhờ Google Play tải + cài mô-đun; tiến độ: { got, total } / { state } / { done:true } / { error }. */
    static void install(Context c, Progress cb) {
        Context app = c.getApplicationContext();
        if (installed(app)) {
            JSObject p = new JSObject();
            p.put("done", true);
            cb.on(p);
            return;
        }
        SplitInstallManager m;
        try {
            m = SplitInstallManagerFactory.create(app);
        } catch (Throwable t) {
            JSObject p = new JSObject();
            p.put("error", "MODULE_UNAVAILABLE");
            cb.on(p);
            return;
        }
        if (listener != null) m.unregisterListener(listener);
        listener = st -> {
            if (!st.moduleNames().contains(NAME)) return;
            JSObject p = new JSObject();
            switch (st.status()) {
                case SplitInstallSessionStatus.DOWNLOADING:
                    p.put("got", st.bytesDownloaded());
                    p.put("total", st.totalBytesToDownload());
                    break;
                case SplitInstallSessionStatus.INSTALLED:
                    SplitCompat.install(app);
                    p.put("done", true);
                    break;
                case SplitInstallSessionStatus.FAILED:
                    p.put("error", "MODULE_" + st.errorCode());
                    break;
                case SplitInstallSessionStatus.CANCELED:
                    p.put("error", "MODULE_CANCELED");
                    break;
                default:
                    p.put("state", st.status());
            }
            cb.on(p);
        };
        m.registerListener(listener);
        m.startInstall(SplitInstallRequest.newBuilder().addModule(NAME).build()).addOnFailureListener(e -> {
            Log.w(TAG, "module install", e);
            // bản cài tay (không qua Play), máy không có Google Play…
            JSObject p = new JSObject();
            p.put("error", "MODULE_UNAVAILABLE");
            cb.on(p);
        });
    }
}
