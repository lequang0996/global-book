package com.fws.globalbook;

import android.content.Context;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Random;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Hàng tải chương chạy hẳn trong code Android (như vBook): một luồng riêng với bộ chạy script ({@link ScriptEngine}) lấy từng chương
 * qua adapter của trang, mỗi chương cách nhau ngẫu nhiên delay[0]–delay[1] ms (mỗi truyện), tối đa `parallel` truyện xen kẽ.
 * Chương tải xong ghi vào thư mục chờ ({@link Staged}) cho JS lưu vào thư viện; hàng tải lưu ở files/dl/state.json,
 * nên app bị tắt rồi mở lại vẫn tải tiếp. Tải hết lượt đầu, các chương lỗi được tải lại MỘT lần.
 * Lượt tải (budget, -1 = không giới hạn) do JS đặt theo gói / lượt còn trong ngày; hết lượt thì các truyện dừng ở "limit".
 * Không phụ thuộc WebView của giao diện: chạy được khi app ở nền và tắt màn hình (WorkService giữ tiến trình).
 */
final class Downloader {

    private static final String TAG = "GbDownload";
    /** trang đòi xác minh / không mở được WebView khi đang chạy nền: tạm nghỉ truyện đó */
    private static final long PAUSE_MS = 10 * 60_000L;

    static final class Ch {
        final int i;
        final String u, t;

        Ch(int i, String u, String t) {
            this.i = i;
            this.u = u;
            this.t = t;
        }

        JSONObject json() throws Exception {
            return new JSONObject().put("i", i).put("u", u).put("t", t);
        }
    }

    private static final class Job {
        String id, title;
        int[] delay = { 3000, 5000 };
        final ArrayDeque<Ch> items = new ArrayDeque<>();
        final ArrayList<Ch> failed = new ArrayList<>();
        boolean retrying = false, retried = false;
        String state = "queued"; // queued | running | limit | paused | done | stopped
        long at, runAt, nextAt, pauseUntil;
        int total, done, failedN, runDone;
    }

    interface Listener {
        void onState(JSObject state);
    }

    private static Downloader inst;

    static synchronized Downloader get(Context c) {
        if (inst == null) inst = new Downloader(c.getApplicationContext());
        return inst;
    }

    private final Context app;
    private final Object lock = new Object();
    private final LinkedHashMap<String, Job> jobs = new LinkedHashMap<>();
    private int budget = -1;
    private int parallel = 1;
    private List<String> strip = new ArrayList<>();
    private volatile Listener listener;
    private final Random rnd = new Random();
    private long savedAt = 0;
    private boolean dirty = false;

    private Downloader(Context c) {
        app = c;
        load();
        Thread t = new Thread(this::loop, "gb-download");
        t.setDaemon(true);
        t.start();
    }

    void setListener(Listener l) {
        listener = l;
    }

    // ------------------------------------------------------------------ điều khiển từ JS
    int add(String id, String title, int[] delay, List<Ch> chs) {
        int n = 0;
        synchronized (lock) {
            Job j = jobs.get(id);
            boolean fresh = j == null || "done".equals(j.state) || "stopped".equals(j.state);
            if (fresh) {
                j = new Job();
                j.id = id;
                j.at = System.currentTimeMillis();
                jobs.remove(id);
                jobs.put(id, j);
            }
            j.title = title;
            j.delay = delay;
            java.util.HashSet<String> have = new java.util.HashSet<>();
            for (Ch c : j.items) have.add(c.u);
            for (Ch c : j.failed) have.add(c.u);
            for (Ch c : chs) {
                if (have.contains(c.u)) continue;
                j.items.add(c);
                have.add(c.u);
                n++;
            }
            j.total += n;
            if (n > 0 && ("limit".equals(j.state) || "paused".equals(j.state))) j.state = "queued";
            if (j.total == 0) jobs.remove(id);
            dirty = true;
            save(true);
            lock.notifyAll();
        }
        emit();
        return n;
    }

    void cancel(String id) {
        synchronized (lock) {
            jobs.remove(id);
            dirty = true;
            save(true);
            lock.notifyAll();
        }
        emit();
    }

    void clearFinished() {
        synchronized (lock) {
            Iterator<Job> it = jobs.values().iterator();
            while (it.hasNext()) {
                String s = it.next().state;
                if ("done".equals(s) || "stopped".equals(s)) it.remove();
            }
            dirty = true;
            save(true);
        }
        emit();
    }

    void config(int budget, int parallel, List<String> strip) {
        synchronized (lock) {
            this.budget = budget;
            this.parallel = Math.max(1, parallel);
            if (strip != null) this.strip = strip;
            for (Job j : jobs.values()) if ("limit".equals(j.state) && budget != 0) j.state = "queued";
            dirty = true;
            save(true);
            lock.notifyAll();
        }
        emit();
    }

    void wake() {
        synchronized (lock) {
            lock.notifyAll();
        }
    }

    /**
     * Người dùng vừa xác minh xong một trang của `host` (mở chương trong trình đọc / duyệt trang nguồn): các truyện đang nghỉ vì trang đó
     * đòi xác minh tải tiếp ngay (cookie xác minh đã có), không chờ hết 10 phút.
     */
    static void resumeHost(String host) {
        Downloader d = inst;
        if (d == null || host == null || host.isEmpty()) return;
        String base = baseOf(host);
        boolean any = false;
        synchronized (d.lock) {
            for (Job j : d.jobs.values()) {
                if (!"paused".equals(j.state)) continue;
                Ch c = j.items.peekFirst();
                String h = c == null ? "" : android.net.Uri.parse(c.u).getHost();
                if (h == null || !baseOf(h).equals(base)) continue;
                j.state = "queued";
                j.pauseUntil = 0;
                j.nextAt = 0;
                any = true;
            }
            if (any) {
                d.dirty = true;
                d.save(true);
                d.lock.notifyAll();
            }
        }
        if (any) {
            Log.i(TAG, "resume after verify " + host);
            d.emit();
        }
    }

    /** tên miền gốc (www.69shuba.com và m.69shuba.com cùng là 69shuba.com) */
    private static String baseOf(String host) {
        String h = host.toLowerCase(java.util.Locale.ROOT);
        String[] p = h.split("\\.");
        return p.length <= 2 ? h : p[p.length - 2] + "." + p[p.length - 1];
    }

    JSObject snapshot() {
        synchronized (lock) {
            JSObject o = new JSObject();
            o.put("budget", budget);
            o.put("parallel", parallel);
            JSArray arr = new JSArray();
            for (Job j : jobs.values()) {
                JSObject x = new JSObject();
                x.put("storyId", j.id);
                x.put("title", j.title);
                x.put("total", j.total);
                x.put("done", j.done);
                x.put("failed", j.failedN);
                x.put("left", j.items.size() + (j.retried ? 0 : j.failed.size()));
                x.put("state", j.state);
                x.put("at", j.at);
                x.put("runAt", j.runAt);
                x.put("runDone", j.runDone);
                x.put("pauseUntil", j.pauseUntil);
                arr.put(x);
            }
            o.put("jobs", arr);
            return o;
        }
    }

    private void emit() {
        Listener l = listener;
        if (l != null) {
            try {
                l.onState(snapshot());
            } catch (Exception ignored) {
            }
        }
    }

    // ------------------------------------------------------------------ vòng tải
    private void loop() {
        ScriptEngine eng = null;
        boolean serviceOn = false;
        long idleSince = 0;
        while (true) {
            Job job = null;
            Ch ch = null;
            try {
                synchronized (lock) {
                    long now = System.currentTimeMillis();
                    // các truyện được chạy: `parallel` truyện đầu (theo thứ tự thêm) chưa xong
                    List<Job> active = new ArrayList<>();
                    for (Job j : jobs.values()) {
                        if ("done".equals(j.state) || "stopped".equals(j.state)) continue;
                        if (active.size() < parallel) active.add(j);
                        else if ("running".equals(j.state)) j.state = "queued";
                    }
                    if (budget == 0) {
                        boolean hit = false;
                        for (Job j : active) if (!"limit".equals(j.state)) {
                            j.state = "limit";
                            dirty = true;
                            hit = true;
                        }
                        if (hit) emit(); // hết lượt tải: báo JS (dòng trạng thái "hết lượt")
                        active.clear();
                    }
                    long wait = Long.MAX_VALUE;
                    for (Job j : active) {
                        long due = Math.max(j.nextAt, j.pauseUntil);
                        if ("paused".equals(j.state) && j.pauseUntil <= now) j.state = "queued";
                        if (due <= now) {
                            if (job == null || due < Math.max(job.nextAt, job.pauseUntil)) job = j;
                        } else wait = Math.min(wait, due - now);
                    }
                    if (job != null) {
                        ch = job.items.poll();
                        if (ch == null && !job.retried && !job.failed.isEmpty()) {
                            // tải hết lượt đầu: tải lại các chương lỗi một lần
                            job.items.addAll(job.failed);
                            job.failed.clear();
                            job.retried = true;
                            job.retrying = true;
                            ch = job.items.poll();
                        }
                        if (ch == null) {
                            job.state = "done";
                            job.retrying = false;
                            dirty = true;
                            save(true);
                            emit(); // báo JS truyện đã tải xong (không thì giao diện vẫn hiện "đang tải")
                            job = null;
                            continue;
                        }
                        if (!"running".equals(job.state)) {
                            job.state = "running";
                            job.runAt = now;
                            job.runDone = job.done;
                        }
                    }
                    if (job == null) {
                        save(false);
                        boolean any = !active.isEmpty();
                        if (!any) {
                            if (serviceOn) {
                                if (idleSince == 0) idleSince = now;
                                if (now - idleSince > 8000) {
                                    WorkService.set(app, "dl", false, null, null);
                                    serviceOn = false;
                                }
                                lock.wait(3000);
                            } else lock.wait();
                        } else lock.wait(Math.min(wait, 60_000));
                        continue;
                    }
                }
                idleSince = 0;
                if (!serviceOn) serviceOn = true;
                WorkService.set(app, "dl", true, Strings.get(app, "dlNotifTitle", "Đang tải truyện"), notifText(job));
                emit();
                if (eng == null) eng = new ScriptEngine(app);
                JSONObject req = new JSONObject()
                    .put("method", "chapter")
                    .put("url", ch.u)
                    .put("interactive", false)
                    .put("args", new JSONArray().put(ch.t).put(new JSONArray(strip)));
                String res = eng.run(req.toString());
                handle(job, ch, res);
            } catch (InterruptedException e) {
                return;
            } catch (Throwable e) {
                Log.w(TAG, "download loop", e);
                try {
                    Thread.sleep(2000);
                } catch (InterruptedException ie) {
                    return;
                }
            }
        }
    }

    private void handle(Job job, Ch ch, String res) {
        JSONObject r;
        try {
            r = new JSONObject(res);
        } catch (Exception e) {
            r = new JSONObject();
        }
        JSONArray lines = r.optBoolean("ok") ? r.optJSONArray("value") : null;
        String error = r.optString("error", "");
        boolean ok = false;
        if (lines != null && lines.length() > 0) {
            try {
                Staged.putChapter(app, job.id, ch.i, ch.u, lines);
                ok = true;
                ReaderAudioPlugin.wakeFor("dl"); // JS nhận chương -> phân tích Names -> biên tập (cả khi tắt màn hình)
            } catch (Exception e) {
                Log.w(TAG, "stage failed", e);
            }
        }
        synchronized (lock) {
            long now = System.currentTimeMillis();
            if (jobs.get(job.id) != job) return; // đã huỷ
            if (ok) {
                if (job.retrying) job.failedN = Math.max(0, job.failedN - 1);
                else job.done++;
                if (budget > 0) budget--;
            } else if ("CHALLENGE".equals(error) || "NO_UI".equals(error)) {
                // trang đòi xác minh (hoặc app đã đóng, không có WebView): nghỉ truyện này 10 phút rồi thử lại chương đó
                job.items.addFirst(ch);
                job.pauseUntil = now + PAUSE_MS;
                job.state = "paused";
            } else if (!job.retrying) {
                job.failed.add(ch);
                job.done++;
                job.failedN++;
            }
            int[] d = job.delay;
            job.nextAt = now + d[0] + (d[1] > d[0] ? rnd.nextInt(d[1] - d[0]) : 0);
            dirty = true;
            save(false);
        }
        emit();
    }

    private String notifText(Job j) {
        int left = j.items.size() + (j.retried ? 0 : j.failed.size());
        return Strings.get(app, "dlNotifText", "%s · còn %d chương", j.title, left);
    }

    // ------------------------------------------------------------------ lưu hàng tải
    private File file() {
        File d = new File(app.getFilesDir(), "dl");
        if (!d.exists()) d.mkdirs();
        return new File(d, "state.json");
    }

    /** Ghi hàng tải: ngay (force) hoặc tối đa 10 giây một lần (file có thể lớn khi tải truyện hàng nghìn chương). */
    private void save(boolean force) {
        if (!dirty) return;
        long now = System.currentTimeMillis();
        if (!force && now - savedAt < 10_000) return;
        try {
            JSONObject o = new JSONObject().put("budget", budget).put("parallel", parallel).put("strip", new JSONArray(strip));
            JSONArray arr = new JSONArray();
            for (Job j : jobs.values()) {
                JSONArray items = new JSONArray();
                for (Ch c : j.items) items.put(c.json());
                JSONArray failed = new JSONArray();
                for (Ch c : j.failed) failed.put(c.json());
                arr.put(new JSONObject()
                    .put("id", j.id).put("title", j.title)
                    .put("delay", new JSONArray().put(j.delay[0]).put(j.delay[1]))
                    .put("items", items).put("failed", failed)
                    .put("retried", j.retried).put("retrying", j.retrying)
                    .put("state", j.state).put("at", j.at).put("total", j.total).put("done", j.done).put("failedN", j.failedN));
            }
            o.put("jobs", arr);
            File f = file();
            File tmp = new File(f.getPath() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(o.toString().getBytes("UTF-8"));
            }
            if (!tmp.renameTo(f)) Log.w(TAG, "save rename failed");
            savedAt = now;
            dirty = false;
        } catch (Exception e) {
            Log.w(TAG, "save failed", e);
        }
    }

    private void load() {
        File f = file();
        if (!f.exists()) return;
        try (FileInputStream in = new FileInputStream(f)) {
            JSONObject o = new JSONObject(new String(ScriptEngine.readAll(in), "UTF-8"));
            budget = o.optInt("budget", -1);
            parallel = Math.max(1, o.optInt("parallel", 1));
            JSONArray s = o.optJSONArray("strip");
            if (s != null) for (int k = 0; k < s.length(); k++) strip.add(s.optString(k));
            JSONArray arr = o.optJSONArray("jobs");
            if (arr == null) return;
            for (int k = 0; k < arr.length(); k++) {
                JSONObject x = arr.getJSONObject(k);
                Job j = new Job();
                j.id = x.getString("id");
                j.title = x.optString("title", "");
                JSONArray d = x.optJSONArray("delay");
                if (d != null && d.length() == 2) j.delay = new int[] { d.getInt(0), d.getInt(1) };
                JSONArray items = x.optJSONArray("items");
                if (items != null) for (int m = 0; m < items.length(); m++) {
                    JSONObject c = items.getJSONObject(m);
                    j.items.add(new Ch(c.getInt("i"), c.getString("u"), c.optString("t", "")));
                }
                JSONArray failed = x.optJSONArray("failed");
                if (failed != null) for (int m = 0; m < failed.length(); m++) {
                    JSONObject c = failed.getJSONObject(m);
                    j.failed.add(new Ch(c.getInt("i"), c.getString("u"), c.optString("t", "")));
                }
                j.retried = x.optBoolean("retried");
                j.retrying = x.optBoolean("retrying");
                j.state = x.optString("state", "queued");
                if ("running".equals(j.state) || "paused".equals(j.state)) j.state = "queued";
                j.at = x.optLong("at");
                j.total = x.optInt("total");
                j.done = x.optInt("done");
                j.failedN = x.optInt("failedN");
                jobs.put(j.id, j);
            }
        } catch (Exception e) {
            Log.w(TAG, "load failed", e);
        }
    }

    /** Có truyện đang chờ / đang tải (để UpdateWorker biết còn việc). */
    boolean busy() {
        synchronized (lock) {
            for (Job j : jobs.values()) if (!"done".equals(j.state) && !"stopped".equals(j.state) && !"limit".equals(j.state)) return true;
            return false;
        }
    }
}
