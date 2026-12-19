package com.fws.globalbook;

import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.concurrent.LinkedBlockingDeque;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Cầu nối giữa giao diện (JS) và phần chạy trong code Android, như vBook:
 *  - call: gọi adapter của trang truyện trong bộ chạy script ({@link ScriptEngine}); 2 luồng, mỗi luồng một QuickJS,
 *    nên một trang đang chờ người dùng xác minh không chặn các trang khác.
 *  - dl*: hàng tải chương chạy trong code Android ({@link Downloader}), kết quả để ở thư mục riêng của app cho JS nhận vào thư viện.
 *  - upd*: tự kiểm tra chương mới mỗi ngày (gói Pro, {@link UpdateWorker}).
 */
@CapacitorPlugin(name = "Engine")
public class EnginePlugin extends Plugin {

    private static final String TAG = "GbEngine";
    private static final int THREADS = 2;

    private static final class Item {
        final PluginCall call;
        final String req, group;
        volatile boolean cancelled = false;

        Item(PluginCall call, String req, String group) {
            this.call = call;
            this.req = req;
            this.group = group;
        }
    }

    private static final LinkedBlockingDeque<Item> queue = new LinkedBlockingDeque<>();
    /**
     * việc nền (bg: tình trạng truyện, chương lấy cho biên tập / phân tích tên nền) chạy ở luồng riêng: trước đây chung 2 luồng với việc
     * người dùng đang chờ, việc nền chiếm cả 2 luồng (vd. chờ trang WebView) thì mở chi tiết truyện quay mãi
     */
    private static final LinkedBlockingDeque<Item> bgQueue = new LinkedBlockingDeque<>();
    private static boolean started = false;

    private static volatile EnginePlugin active;

    @Override
    public void load() {
        active = this;
        startWorkers(getContext().getApplicationContext());
        Downloader.get(getContext()).setListener(state -> {
            EnginePlugin p = active;
            if (p != null) p.notifyListeners("dl", state);
        });
    }

    @Override
    protected void handleOnDestroy() {
        if (active == this) active = null;
        super.handleOnDestroy();
    }

    private static synchronized void startWorkers(android.content.Context app) {
        if (started) return;
        started = true;
        for (int i = 0; i <= THREADS; i++) {
            final boolean bg = i == THREADS;
            final LinkedBlockingDeque<Item> q = bg ? bgQueue : queue;
            Thread t = new Thread(() -> {
                ScriptEngine e;
                try {
                    e = new ScriptEngine(app);
                } catch (Throwable ex) {
                    Log.e(TAG, "engine init failed", ex);
                    // không dựng được: trả lỗi cho mọi lời gọi
                    while (true) {
                        try {
                            Item it = q.take();
                            it.call.reject("ENGINE_INIT");
                        } catch (InterruptedException ie) {
                            return;
                        }
                    }
                }
                while (true) {
                    Item it;
                    try {
                        it = q.take();
                    } catch (InterruptedException ie) {
                        return;
                    }
                    if (it.cancelled) continue;
                    String res = e.run(it.req);
                    if (it.cancelled) continue;
                    JSObject ret = new JSObject();
                    ret.put("res", res);
                    it.call.resolve(ret);
                }
            }, bg ? "gb-engine-bg" : "gb-engine-ui-" + i);
            t.setDaemon(true);
            t.start();
        }
    }

    /** req: chuỗi JSON { method, url, args, interactive, group } -> { res: chuỗi JSON { ok, value | error } } */
    @PluginMethod
    public void call(PluginCall call) {
        String req = call.getString("req");
        if (req == null) {
            call.reject("req is required");
            return;
        }
        String group = "";
        boolean bg = false;
        try {
            JSONObject o = new JSONObject(req);
            group = o.optString("group", "");
            bg = o.optBoolean("bg", false);
        } catch (Exception ignored) {
        }
        (bg ? bgQueue : queue).add(new Item(call, req, group));
    }

    /** Bỏ các lời gọi đang chờ của một nhóm (mở truyện khác, tìm từ khoá khác) + trang WebView của nhóm đó. */
    @PluginMethod
    public void cancel(PluginCall call) {
        String group = call.getString("group", "");
        if (!group.isEmpty()) {
            for (LinkedBlockingDeque<Item> q : java.util.Arrays.asList(queue, bgQueue)) {
                Iterator<Item> it = q.iterator();
                while (it.hasNext()) {
                    Item x = it.next();
                    if (group.equals(x.group)) {
                        x.cancelled = true;
                        it.remove();
                        x.call.reject("CANCELLED");
                    }
                }
            }
            WebPagePlugin.cancelGroup(group);
        }
        call.resolve();
    }

    /** Chữ theo ngôn ngữ giao diện cho phần chạy trong code Android (trang xác minh, thông báo tải / chương mới). */
    @PluginMethod
    public void setStrings(PluginCall call) {
        JSObject s = call.getData();
        ScriptEngine.verifyHint = s.getString("verifyHint", ScriptEngine.verifyHint);
        ScriptEngine.closeLabel = s.getString("close", ScriptEngine.closeLabel);
        Strings.save(getContext(), s);
        call.resolve();
    }

    // ------------------------------------------------------------------ tải chương (Downloader)
    /** Thêm chương vào hàng tải của truyện: { id, title, delay: [min, max], items: [{ i, u, t }] } */
    @PluginMethod
    public void dlAdd(PluginCall call) {
        try {
            JSObject d = call.getData();
            JSONArray arr = d.getJSONArray("items");
            List<Downloader.Ch> items = new ArrayList<>();
            for (int k = 0; k < arr.length(); k++) {
                JSONObject o = arr.getJSONObject(k);
                items.add(new Downloader.Ch(o.getInt("i"), o.getString("u"), o.optString("t", "")));
            }
            JSONArray dl = d.optJSONArray("delay");
            int[] delay = dl != null && dl.length() == 2 ? new int[] { dl.getInt(0), dl.getInt(1) } : new int[] { 3000, 5000 };
            int added = Downloader.get(getContext()).add(d.getString("id"), d.getString("title", ""), delay, items);
            JSObject ret = new JSObject();
            ret.put("added", added);
            ret.put("state", Downloader.get(getContext()).snapshot());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void dlCancel(PluginCall call) {
        Downloader.get(getContext()).cancel(call.getString("id", ""));
        call.resolve();
    }

    @PluginMethod
    public void dlClearFinished(PluginCall call) {
        Downloader.get(getContext()).clearFinished();
        call.resolve();
    }

    /** Lượt tải còn được dùng (-1: không giới hạn), số truyện tải cùng lúc, các dòng rác bỏ ngay khi đọc trang. */
    @PluginMethod
    public void dlConfig(PluginCall call) {
        JSObject d = call.getData();
        List<String> strip = new ArrayList<>();
        JSONArray s = d.optJSONArray("strip");
        if (s != null) for (int k = 0; k < s.length(); k++) strip.add(s.optString(k));
        Downloader.get(getContext()).config(d.getInteger("budget", -1), d.getInteger("parallel", 1), s == null ? null : strip);
        call.resolve();
    }

    @PluginMethod
    public void dlState(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("state", Downloader.get(getContext()).snapshot());
        call.resolve(ret);
    }

    /** Lấy (và xoá khỏi thư mục chờ) các chương đã tải xong / mục lục mới để JS lưu vào thư viện. */
    @PluginMethod
    public void takeStaged(PluginCall call) {
        int max = call.getInt("max", 50);
        JSObject ret = new JSObject();
        ret.put("items", Staged.take(getContext(), max));
        ret.put("toc", Staged.takeToc(getContext()));
        call.resolve(ret);
    }

    /** JS đã lưu các mục này vào thư viện: xoá khỏi thư mục chờ. */
    @PluginMethod
    public void ackStaged(PluginCall call) {
        try {
            Staged.ack(getContext(), call.getData().optJSONArray("keys"));
        } catch (Exception ignored) {
        }
        Downloader.get(getContext()).wake();
        call.resolve();
    }

    // ------------------------------------------------------------------ chương mới (gói Pro)
    /**
     * Danh sách truyện tự kiểm tra chương mới: { on, stories: [{ id, url, title, urls: [link các chương đã có] }] }.
     * on=false (không phải Pro) thì tắt.
     */
    @PluginMethod
    public void updSet(PluginCall call) {
        try {
            JSObject d = call.getData();
            UpdateWorker.configure(getContext(), d.getBoolean("on", false), d.optJSONArray("stories"));
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void updState(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("state", UpdateWorker.state(getContext()));
        call.resolve(ret);
    }

    // ------------------------------------------------------------------ giọng đọc AI (KorvaTTS, gói Pro)
    @PluginMethod
    public void voiceStatus(PluginCall call) {
        JSObject r = new JSObject();
        r.put("installed", VoiceFiles.installed(getContext()));
        r.put("module", VoiceModule.installed(getContext()));
        r.put("busy", VoiceStore.busy());
        r.put("bytes", VoiceStore.size(getContext()));
        call.resolve(r);
    }

    /** Tải model: { files: [{ url, path, size }] }; tiến độ qua sự kiện "voice" { got, total } / { done } / { error }. */
    @PluginMethod
    public void voiceInstall(PluginCall call) {
        JSONArray files = call.getData().optJSONArray("files");
        if (files == null || files.length() == 0) {
            call.reject("no files");
            return;
        }
        VoiceStore.install(getContext(), files, p -> {
            EnginePlugin a = active;
            if (a != null) a.notifyListeners("voice", p);
        });
        call.resolve();
    }

    /** Nhờ Google Play cài mô-đun giọng đọc (ONNX Runtime); tiến độ qua sự kiện "voiceModule" { got, total } / { done } / { error }. */
    @PluginMethod
    public void voiceModule(PluginCall call) {
        VoiceModule.install(getContext(), p -> {
            EnginePlugin a = active;
            if (a != null) a.notifyListeners("voiceModule", p);
        });
        call.resolve();
    }

    @PluginMethod
    public void voiceRemove(PluginCall call) {
        if (preview != null) preview.shutdown();
        preview = null;
        VoiceStore.remove(getContext());
        call.resolve();
    }

    private static AiVoice preview;

    /** Nghe thử một giọng (đọc thẳng, không ghi file). */
    @PluginMethod
    public void voicePreview(PluginCall call) {
        if (!VoiceFiles.installed(getContext())) {
            call.reject("NOT_INSTALLED");
            return;
        }
        if (preview == null) preview = VoiceModule.create(getContext());
        if (preview == null) {
            call.reject("MODULE_MISSING");
            return;
        }
        preview.speak(call.getString("text", ""), (String[]) null, call.getString("voice", "khanh_vy"), call.getFloat("rate", 1f), call.getInt("steps", 4), "preview",
            (id, ok) -> {
                if (ok) call.resolve();
                else call.reject("AI_VOICE");
            });
    }

    @PluginMethod
    public void voicePreviewStop(PluginCall call) {
        if (preview != null) preview.stop();
        call.resolve();
    }

    static JSArray toArray(List<?> l) {
        JSArray a = new JSArray();
        for (Object o : l) a.put(o);
        return a;
    }
}
