package com.fws.globalbook;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.WebView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Cầu nối JS ↔ ReaderAudioService: bật/cập nhật/tắt dịch vụ nghe nền, nhận lệnh từ thông báo. */
@CapacitorPlugin(name = "ReaderAudio")
public class ReaderAudioPlugin extends Plugin {

    private static ReaderAudioPlugin instance;

    @Override
    public void load() {
        instance = this;
    }

    static void emit(String cmd) {
        if (instance == null || cmd == null) return;
        JSObject data = new JSObject();
        data.put("cmd", cmd);
        instance.notifyListeners("control", data, true);
    }

    @PluginMethod
    public void start(PluginCall call) {
        askNotificationPermission();
        send(call, true);
    }

    @PluginMethod
    public void update(PluginCall call) {
        send(call, false);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), ReaderAudioService.class));
        keepRenderer(false);
        call.resolve();
    }

    private void send(PluginCall call, boolean start) {
        try {
            Intent i = new Intent(getContext(), ReaderAudioService.class)
                .setAction(ReaderAudioService.ACTION_UPDATE)
                .putExtra("title", call.getString("title", ""))
                .putExtra("text", call.getString("text", ""))
                .putExtra("playing", call.getBoolean("playing", true));
            ContextCompat.startForegroundService(getContext(), i);
            keepRenderer(true);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    /**
     * Vòng đọc TTS chạy bằng JS trong WebView. Mặc định Android hạ ưu tiên tiến trình hiển thị của WebView khi app
     * không còn trên màn hình (sang app khác, tắt màn hình), sau vài phút có thể bị đóng băng / đóng -> giọng đọc tắt.
     * Khi đang nghe thì giữ ưu tiên cao cả lúc chạy nền; tắt nghe thì trả lại mặc định.
     */
    private void keepRenderer(boolean on) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getActivity() == null) return;
        getActivity().runOnUiThread(() -> {
            try {
                WebView wv = getBridge().getWebView();
                if (wv != null) wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, !on);
            } catch (Exception ignored) {
            }
        });
    }

    private void askNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33 || getActivity() == null) return;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4108);
        }
    }
}
