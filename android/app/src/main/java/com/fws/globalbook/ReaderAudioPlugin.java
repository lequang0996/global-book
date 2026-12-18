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
                p.endWake();
            }
            // sang chương / hết chương nạp sẵn: đánh thức JS (HyperOS dừng WebView ~2 phút sau khi tắt màn hình) để JS nạp bù
            if ("chapter".equals(ev) || "needNext".equals(ev)) p.wake(ev);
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
        p.setAi(call.getString("aiVoice", ""), call.getInt("aiSteps", 16));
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

    // ------------------------------------------------------------------ đánh thức JS khi cần nạp chương
    // Đo trên Redmi (HyperOS): tắt màn hình ~2 phút là trang trong WebView bị coi là tab nền và dừng hẳn, JS không nhận được
    // sự kiện sang chương nên không nạp bù được chương kế. Mỗi lần phần Android sang chương (hoặc hết chương nạp sẵn) thì báo
    // WebView là cửa sổ đang hiện (+ resumeTimers) cho tới khi JS gửi xong chương kế (setQueue) hoặc tối đa WAKE_MAX, rồi trả lại
    // trạng thái thật của cửa sổ. Chỉ vài giây mỗi chương (không báo liên tục mỗi 3 giây như bản cũ, tốn pin).
    private static final long WAKE_MAX = 90_000;
    private long wakeUntil = 0;
    /**
     * Đang có việc biên tập / phân tích Names (JS báo qua keepAlive): giữ WebView chạy suốt tới khi hết việc. Đo trên Redmi: tắt màn hình
     * ~1 phút là JS đứng, chương đã tải không được biên tập tới khi mở màn hình. Chỉ khi có việc; hết việc thì trả lại trạng thái thật.
     */
    private boolean hold = false;
    private final Runnable wakeTick = new Runnable() {
        @Override
        public void run() {
            if (hold) wakeUntil = System.currentTimeMillis() + WAKE_MAX;
            if (System.currentTimeMillis() > wakeUntil) {
                endWake();
                return;
            }
            try {
                WebView wv = getBridge().getWebView();
                if (wv != null) {
                    if (wv.getWindowVisibility() != View.VISIBLE) wv.dispatchWindowVisibilityChanged(View.VISIBLE);
                    wv.resumeTimers();
                    wv.onResume();
                }
            } catch (Exception ignored) {}
            ui.postDelayed(this, 2000);
        }
    };

    void wake(String why) {
        ui.post(() -> {
            boolean was = wakeUntil > System.currentTimeMillis();
            wakeUntil = System.currentTimeMillis() + WAKE_MAX;
            android.util.Log.i("GbTts", "wake js (" + why + ")" + (was ? " again" : ""));
            ui.removeCallbacks(wakeTick);
            wakeTick.run();
        });
    }

    /** JS đã nạp xong (hoặc dừng nghe): trả lại trạng thái thật của cửa sổ WebView sau 1 giây. */
    void endWake() {
        ui.post(() -> {
            if (wakeUntil == 0 || hold) return;
            wakeUntil = 0;
            ui.removeCallbacks(wakeTick);
            ui.postDelayed(() -> {
                if (wakeUntil != 0) return;
                try {
                    WebView wv = getBridge().getWebView();
                    if (wv != null) wv.dispatchWindowVisibilityChanged(wv.getWindowVisibility());
                } catch (Exception ignored) {}
                android.util.Log.i("GbTts", "wake end");
            }, 1000);
        });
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
        if (!list.isEmpty()) endWake();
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
        // giờ hẹn là mốc thời gian (ms) lớn hơn int: JSON đọc thành Long, call.getDouble trả null (lỗi cũ: hẹn giờ không bao giờ chạy)
        Object v = call.getData().opt("at");
        long at = v instanceof Number ? ((Number) v).longValue() : 0;
        TtsPlayer.get(getContext()).setSleep(at, call.getBoolean("chapter", false));
        call.resolve();
    }

    @PluginMethod
    public void state(PluginCall call) {
        call.resolve(TtsPlayer.get(getContext()).state());
    }

    @PluginMethod
    public void stop(PluginCall call) {
        TtsPlayer.get(getContext()).stop();
        endWake();
        ttsKeep = false;
        keepRenderer();
        call.resolve();
    }

    // ------------------------------------------------------------------ dịch vụ nền cho tải chương / biên tập
    @PluginMethod
    public void work(PluginCall call) {
        boolean on = call.getBoolean("on", false);
        if (on) askNotificationPermission();
        // dịch vụ dùng chung với hàng tải của code Android (Downloader): chỉ tắt khi không còn bên nào cần
        WorkService.set(getContext(), call.getString("owner", "edit"), on, call.getString("title", ""), call.getString("text", ""));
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
    private void keepRenderer() {
        final boolean on = ttsKeep || workKeep;
        ui.post(() -> {
            try {
                WebView wv = getBridge().getWebView();
                if (wv != null) wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, !on);
            } catch (Exception ignored) {}
        });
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

    /** Ghi log của JS vào logcat (thẻ GbTts): đo việc nghe khi tắt màn hình. */
    @PluginMethod
    public void log(PluginCall call) {
        android.util.Log.i("GbTts", call.getString("msg", ""));
        call.resolve();
    }

    @PluginMethod
    public void keepAlive(PluginCall call) {
        workKeep = call.getBoolean("on", false);
        keepRenderer();
        ui.post(() -> {
            if (workKeep == hold) return;
            hold = workKeep;
            if (hold) wake("work");
            else endWake();
        });
        call.resolve();
    }

    /** Code Android vừa tải xong một chương (JS có thể đang đứng vì tắt màn hình): đánh thức để JS nhận chương rồi xếp Names + biên tập. */
    static void wakeFor(String why) {
        ReaderAudioPlugin p = instance;
        if (p != null) p.wake(why);
    }

    private void askNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33 || getActivity() == null) return;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4108);
        }
    }
}
