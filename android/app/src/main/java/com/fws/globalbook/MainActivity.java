package com.fws.globalbook;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ReaderAudioPlugin.class);
        registerPlugin(WebPagePlugin.class);
        registerPlugin(GuardPlugin.class);
        registerPlugin(EnginePlugin.class);
        registerPlugin(HachimiPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // HyperOS (ProcessPowerCleaner "ScreenOffCPUCheckKill") giết tiến trình vẽ của WebView khi tắt màn hình mà nó dùng > 2% CPU
        // (biên tập nền). Mặc định Android tắt luôn cả app -> giọng đọc (TtsPlayer, chạy trong code Android) dừng sau 40–60 phút.
        // Nhận sự kiện để app sống tiếp (giọng đọc, hàng tải, AI biên tập vẫn chạy), rồi dựng lại giao diện: JS nối lại phiên nghe
        // (tts.ts reattach) và việc biên tập (restoreEdits).
        if (bridge != null) bridge.addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                Log.w("GbTts", "webview renderer gone (crash=" + detail.didCrash() + "), rebuilding UI");
                rebuildUi();
                return true;
            }
        });
        // mọi thiết bị luôn màn hình dọc (chủ app chọn; cùng android:screenOrientation trong manifest).
        // Lưu ý: Android 16+ trên màn hình lớn (sw ≥ 600dp) bỏ qua khoá xoay với app target SDK ≥ 36, không có cách tắt ở SDK 37
        setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        try {
            android.os.Bundle md = getPackageManager()
                .getApplicationInfo(getPackageName(), android.content.pm.PackageManager.GET_META_DATA).metaData;
            if (md != null && "true".equals(String.valueOf(md.get("gb.webDebug")))) android.webkit.WebView.setWebContentsDebuggingEnabled(true);
        } catch (Exception ignored) {
        }
    }

    private boolean rebuilding = false;

    /** Dựng lại Activity (WebView mới); tiến trình app, dịch vụ nghe / tải và TtsPlayer giữ nguyên. */
    private void rebuildUi() {
        if (rebuilding) return;
        rebuilding = true;
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            try {
                if (bridge != null && bridge.getWebView() != null) {
                    WebView dead = bridge.getWebView();
                    if (dead.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) dead.getParent()).removeView(dead);
                }
            } catch (Exception ignored) {}
            recreate();
        });
    }
}
