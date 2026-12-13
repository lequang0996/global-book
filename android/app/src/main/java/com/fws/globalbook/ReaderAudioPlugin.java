package com.fws.globalbook;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.view.View;
import android.webkit.WebView;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Cầu nối JS ↔ TtsPlayer (vòng đọc TTS trong code Android) + dịch vụ nền cho việc tải / biên tập (WorkService).
 * Sự kiện gửi lên JS: seg (câu đang đọc), chapter (tự sang chương kế), needNext, end, state, sleep, control (prev / next khi chưa nạp sẵn).
 */
@CapacitorPlugin(name = "ReaderAudio")
public class ReaderAudioPlugin extends Plugin {

    private static ReaderAudioPlugin instance;

    @Override
    public void load() {
        instance = this;
        TtsPlayer.get(getContext()).events = (ev, data) -> {
            ReaderAudioPlugin p = instance;
            if (p == null) return;
            // giữ sự kiện quan trọng tới khi JS nhận (JS có thể đang bị hệ thống tạm dừng)
            boolean retain = !"seg".equals(ev);
            if ("state".equals(ev) && !data.optBoolean("active", true)) {
                // dừng nghe từ thông báo / tai nghe: thôi giữ WebView chạy cho TTS
                p.ttsKeep = false;
                p.keepRenderer();
            }
            p.notifyListeners(ev, data, retain);
        };
    }

    static void emit(String cmd) {
        if (instance == null || cmd == null) return;
        JSObject data = new JSObject();
        data.put("cmd", cmd);
        instance.notifyListeners("control", data, true);
    }

    private static TtsPlayer.Chapter chapterOf(PluginCall call) {
        return chapterOf(call.getData());
    }

    private static TtsPlayer.Chapter chapterOf(JSObject o) {
        TtsPlayer.Chapter ch = new TtsPlayer.Chapter();
        ch.key = o.getString("key", "");
        ch.title = o.getString("title", "");
        try {
            org.json.JSONArray t = o.optJSONArray("texts");
            org.json.JSONArray l = o.optJSONArray("lines");
            if (t == null) t = new org.json.JSONArray();
            if (l == null) l = new org.json.JSONArray();
            ch.texts = new String[t.length()];
            ch.lines = new int[t.length()];
            for (int i = 0; i < t.length(); i++) {
                ch.texts[i] = t.getString(i);
                ch.lines[i] = i < l.length() ? l.getInt(i) : 0;
            }
        } catch (Exception e) {
            ch.texts = new String[0];
            ch.lines = new int[0];
        }
        return ch;
    }

    private void applyOptions(PluginCall call) {
        TtsPlayer p = TtsPlayer.get(getContext());
        Double rate = call.getDouble("rate");
        Double pitch = call.getDouble("pitch");
        p.setOptions(
            call.getString("lang", "vi-VN"),
            rate == null ? 1f : rate.floatValue(),
            pitch == null ? 1f : pitch.floatValue(),
            call.getInt("voice", -1),
            call.getBoolean("autoNext", true)
        );
        p.setNotifText(call.getString("text", ""));
    }

    @PluginMethod
    public void play(PluginCall call) {
        askNotificationPermission();
        applyOptions(call);
        TtsPlayer.get(getContext()).play(chapterOf(call), call.getInt("start", 0));
        ttsKeep = true;
        keepRenderer();
        call.resolve();
    }

    @PluginMethod
    public void setOptions(PluginCall call) {
        applyOptions(call);
        call.resolve();
    }

    @PluginMethod
    public void setQueue(PluginCall call) {
        java.util.ArrayList<TtsPlayer.Chapter> list = new java.util.ArrayList<>();
        try {
            JSArray arr = call.getArray("chapters", new JSArray());
            for (int i = 0; i < arr.length(); i++) {
                TtsPlayer.Chapter ch = chapterOf(JSObject.fromJSONObject(arr.getJSONObject(i)));
                if (ch.texts.length > 0) list.add(ch);
            }
        } catch (Exception ignored) {}
        TtsPlayer.get(getContext()).setQueue(list);
        call.resolve();
    }

    @PluginMethod
    public void pause(PluginCall call) {
        TtsPlayer.get(getContext()).pause();
        call.resolve();
    }

    @PluginMethod
    public void resume(PluginCall call) {
        TtsPlayer.get(getContext()).resume();
        call.resolve();
    }

    @PluginMethod
    public void seek(PluginCall call) {
        TtsPlayer.get(getContext()).seek(call.getInt("pos", 0));
        call.resolve();
    }

    @PluginMethod
    public void nextChapter(PluginCall call) {
        TtsPlayer.get(getContext()).nextChapter();
        call.resolve();
    }

    @PluginMethod
    public void setSleep(PluginCall call) {
        Double at = call.getDouble("at");
        TtsPlayer.get(getContext()).setSleep(at == null ? 0 : at.longValue(), call.getBoolean("chapter", false));
        call.resolve();
    }

    @PluginMethod
    public void state(PluginCall call) {
        call.resolve(TtsPlayer.get(getContext()).state());
    }

    @PluginMethod
    public void stop(PluginCall call) {
        TtsPlayer.get(getContext()).stop();
        ttsKeep = false;
        keepRenderer();
        call.resolve();
    }

    // ------------------------------------------------------------------ dịch vụ nền cho tải chương / biên tập
    @PluginMethod
    public void work(PluginCall call) {
        boolean on = call.getBoolean("on", false);
        Intent i = new Intent(getContext(), WorkService.class);
        try {
            if (on) {
                askNotificationPermission();
                i.putExtra("title", call.getString("title", ""));
                i.putExtra("text", call.getString("text", ""));
                ContextCompat.startForegroundService(getContext(), i);
            } else {
                // không gọi stopService ngay: nếu dịch vụ chưa kịp startForeground thì Android giết app
                // (ForegroundServiceDidNotStartInTimeException); gửi lệnh dừng để dịch vụ tự dừng sau startForeground
                i.setAction(WorkService.ACTION_STOP);
                try {
                    getContext().startService(i);
                } catch (Exception e) {
                    getContext().stopService(new Intent(getContext(), WorkService.class));
                }
            }
        } catch (Exception ignored) {}
        call.resolve();
    }

    /** Mở trang cài đặt pin của app (Xiaomi: "Tiết kiệm pin" → Không hạn chế; máy khác: thông tin ứng dụng). */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        String pkg = getContext().getPackageName();
        boolean ok = false;
        if (Build.MANUFACTURER != null && Build.MANUFACTURER.toLowerCase().matches(".*(xiaomi|redmi|poco).*")) {
            try {
                Intent mi = new Intent("miui.intent.action.HIDDEN_APPS_CONFIG_ACTIVITY");
                mi.putExtra("package_name", pkg);
                mi.putExtra("package_label", getContext().getString(R.string.app_name));
                mi.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(mi);
                ok = true;
            } catch (Exception ignored) {}
        }
        if (!ok) {
            try {
                Intent d = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:" + pkg));
                d.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(d);
                ok = true;
            } catch (Exception ignored) {}
        }
        JSObject r = new JSObject();
        r.put("ok", ok);
        r.put("xiaomi", Build.MANUFACTURER != null && Build.MANUFACTURER.toLowerCase().matches(".*(xiaomi|redmi|poco).*"));
        call.resolve(r);
    }

    @PluginMethod
    public void deviceInfo(PluginCall call) {
        JSObject r = new JSObject();
        r.put("manufacturer", Build.MANUFACTURER);
        r.put("xiaomi", Build.MANUFACTURER != null && Build.MANUFACTURER.toLowerCase().matches(".*(xiaomi|redmi|poco).*"));
        call.resolve(r);
    }

    /**
     * Việc nền (tải, biên tập) chạy bằng JS trong WebView. Mặc định Android hạ ưu tiên tiến trình hiển thị của WebView khi app
     * không còn trên màn hình; khi đang nghe / tải / biên tập thì giữ ưu tiên cao, xong thì trả lại mặc định.
     */
    private boolean ttsKeep = false;
    private boolean workKeep = false;
    private final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
    /**
     * Khi app ra nền, Android báo cửa sổ của WebView bị ẩn; Chromium coi trang là tab nền và kìm hẳn mọi việc của trang
     * (setTimeout 0,3 giây thành 30 giây, fetch / phản hồi của plugin đứng; đo trên Redmi / HyperOS khi tắt màn hình), nên vòng tải chương /
     * biên tập (JS) đứng dù dịch vụ nền vẫn chạy. Trong lúc có việc nền: cứ 3 giây báo lại cho WebView là cửa sổ đang hiện
     * (trang chạy như khi màn hình bật) + resumeTimers(); hết việc thì trả lại trạng thái thật của cửa sổ.
     */
    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!(ttsKeep || workKeep)) return;
            try {
                WebView wv = getBridge().getWebView();
                if (wv != null) {
                    if (wv.getWindowVisibility() != View.VISIBLE) wv.dispatchWindowVisibilityChanged(View.VISIBLE);
                    wv.resumeTimers();
                    wv.onResume();
                }
            } catch (Exception ignored) {}
            ui.postDelayed(this, 3000);
        }
    };

    private void keepRenderer() {
        final boolean on = ttsKeep || workKeep;
        ui.post(() -> {
            try {
                WebView wv = getBridge().getWebView();
                if (wv != null) {
                    wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, !on);
                    // hết việc nền: trả lại trạng thái thật của cửa sổ (app đang ở nền thì trang lại là tab nền)
                    if (!on) wv.dispatchWindowVisibilityChanged(wv.getWindowVisibility());
                }
            } catch (Exception ignored) {}
            ui.removeCallbacks(tick);
            if (on) ui.post(tick);
        });
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        if (ttsKeep || workKeep) {
            ui.removeCallbacks(tick);
            ui.postDelayed(tick, 500);
        }
    }

    /**
     * Chờ ms mili giây bằng hẹn giờ của code Android rồi trả về JS. Khi app ở nền và tắt màn hình, WebView kìm setTimeout
     * (0,3 giây thành 30 giây) nhưng lời gọi plugin vẫn trả về ngay: vòng tải / biên tập dùng hẹn giờ này (như vBook giữ nhịp ở code Android).
     */
    @PluginMethod
    public void sleep(PluginCall call) {
        int ms = Math.max(0, call.getInt("ms", 0));
        ui.postDelayed(call::resolve, ms);
    }

    @PluginMethod
    public void keepAlive(PluginCall call) {
        workKeep = call.getBoolean("on", false);
        keepRenderer();
        call.resolve();
    }

    private void askNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33 || getActivity() == null) return;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4108);
        }
    }
}
