package com.fws.globalbook;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashSet;
import java.util.List;
import java.util.Random;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Tự kiểm tra chương mới (gói Pro), chạy trong code Android bằng WorkManager nên vẫn chạy khi app đã đóng:
 * mỗi truyện một lần mỗi ngày, vào một phút ngẫu nhiên riêng trong ngày (`slot`, các truyện kiểm tra vào lúc khác nhau).
 * Có chương mới thì ghi mục lục mới vào thư mục chờ ({@link Staged#putToc}), tự xếp tải hết các chương đó ({@link Downloader})
 * và hiện thông báo. JS nhận mục lục mới vào thư viện khi app mở.
 */
public class UpdateWorker extends Worker {

    private static final String TAG = "GbUpdate";
    private static final String WORK = "gb-new-chapters";
    private static final String CHANNEL = "new_chapters";
    private static final Object LOCK = new Object();

    public UpdateWorker(@NonNull Context c, @NonNull WorkerParameters p) {
        super(c, p);
    }

    private static File file(Context c) {
        File d = new File(c.getFilesDir(), "upd");
        if (!d.exists()) d.mkdirs();
        return new File(d, "stories.json");
    }

    private static JSONObject read(Context c) {
        File f = file(c);
        if (!f.exists()) return new JSONObject();
        try (FileInputStream in = new FileInputStream(f)) {
            return new JSONObject(new String(ScriptEngine.readAll(in), "UTF-8"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static void write(Context c, JSONObject o) {
        try {
            File f = file(c);
            File tmp = new File(f.getPath() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(o.toString().getBytes("UTF-8"));
            }
            tmp.renameTo(f);
        } catch (Exception e) {
            Log.w(TAG, "save failed", e);
        }
    }

    /**
     * JS đặt danh sách truyện: stories [{ id, url, title, count, urls? }] (urls: link mọi chương đã có, chỉ gửi khi số chương đổi).
     * Truyện đã có giữ nguyên phút kiểm tra; truyện mới nhận một phút ngẫu nhiên trong ngày.
     */
    static void configure(Context c, boolean on, JSONArray stories) throws Exception {
        synchronized (LOCK) {
            JSONObject cur = read(c);
            JSONObject old = cur.optJSONObject("stories");
            if (old == null) old = new JSONObject();
            JSONObject next = new JSONObject();
            Random rnd = new Random();
            if (stories != null) {
                for (int k = 0; k < stories.length(); k++) {
                    JSONObject s = stories.getJSONObject(k);
                    String id = s.getString("id");
                    JSONObject prev = old.optJSONObject(id);
                    JSONObject o = prev != null ? prev : new JSONObject().put("slot", rnd.nextInt(24 * 60)).put("last", 0);
                    o.put("url", s.getString("url"));
                    o.put("title", s.optString("title", ""));
                    if (s.has("urls")) {
                        o.put("urls", s.getJSONArray("urls"));
                        o.put("count", s.optInt("count", s.getJSONArray("urls").length()));
                    } else if (!o.has("urls")) continue; // chưa có danh sách chương: chờ lần sau
                    next.put(id, o);
                }
            }
            cur.put("on", on);
            cur.put("stories", next);
            write(c, cur);
        }
        WorkManager wm = WorkManager.getInstance(c);
        if (on) {
            PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(UpdateWorker.class, 1, TimeUnit.HOURS)
                .setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build();
            wm.enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, req);
        } else wm.cancelUniqueWork(WORK);
    }

    static JSObject state(Context c) {
        synchronized (LOCK) {
            JSObject out = new JSObject();
            JSONObject cur = read(c);
            out.put("on", cur.optBoolean("on"));
            JSArray arr = new JSArray();
            JSONObject st = cur.optJSONObject("stories");
            if (st != null) {
                java.util.Iterator<String> it = st.keys();
                while (it.hasNext()) {
                    String id = it.next();
                    JSONObject o = st.optJSONObject(id);
                    JSObject x = new JSObject();
                    x.put("id", id);
                    x.put("slot", o.optInt("slot"));
                    x.put("last", o.optLong("last"));
                    x.put("count", o.optInt("count"));
                    arr.put(x);
                }
            }
            out.put("stories", arr);
            return out;
        }
    }

    @NonNull
    @Override
    public Result doWork() {
        Context c = getApplicationContext();
        List<String> due = new ArrayList<>();
        synchronized (LOCK) {
            JSONObject cur = read(c);
            if (!cur.optBoolean("on")) return Result.success();
            JSONObject st = cur.optJSONObject("stories");
            if (st == null) return Result.success();
            long now = System.currentTimeMillis();
            Calendar cal = Calendar.getInstance();
            int minute = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE);
            java.util.Iterator<String> it = st.keys();
            while (it.hasNext()) {
                String id = it.next();
                JSONObject o = st.optJSONObject(id);
                long last = o.optLong("last");
                // mỗi ngày một lần, từ phút riêng của truyện trở đi (máy tắt / không mạng đúng lúc thì lần chạy sau làm bù)
                boolean today = last > 0 && sameDay(last, now);
                if (!today && minute >= o.optInt("slot")) due.add(id);
                else if (now - last > 36 * 3600_000L) due.add(id);
            }
        }
        if (due.isEmpty()) return Result.success();
        ScriptEngine eng;
        try {
            eng = new ScriptEngine(c);
        } catch (Throwable e) {
            Log.e(TAG, "engine", e);
            return Result.retry();
        }
        int found = 0;
        try {
            for (String id : due) {
                if (isStopped()) break;
                found += check(c, eng, id);
            }
        } finally {
            eng.close();
        }
        // chương mới đang được tải: giữ việc này chạy (tối đa ~9 phút) để tiến trình không bị đóng giữa chừng
        if (found > 0) {
            long end = System.currentTimeMillis() + 9 * 60_000L;
            Downloader d = Downloader.get(c);
            while (!isStopped() && d.busy() && System.currentTimeMillis() < end) {
                try {
                    Thread.sleep(5000);
                } catch (InterruptedException e) {
                    break;
                }
            }
        }
        return Result.success();
    }

    private static boolean sameDay(long a, long b) {
        Calendar x = Calendar.getInstance();
        x.setTimeInMillis(a);
        Calendar y = Calendar.getInstance();
        y.setTimeInMillis(b);
        return x.get(Calendar.YEAR) == y.get(Calendar.YEAR) && x.get(Calendar.DAY_OF_YEAR) == y.get(Calendar.DAY_OF_YEAR);
    }

    /** Kiểm tra một truyện; trả về số chương mới. */
    private int check(Context c, ScriptEngine eng, String id) {
        JSONObject o;
        synchronized (LOCK) {
            JSONObject st = read(c).optJSONObject("stories");
            o = st == null ? null : st.optJSONObject(id);
        }
        if (o == null) return 0;
        String url = o.optString("url");
        String res;
        try {
            res = eng.run(new JSONObject().put("method", "toc").put("url", url).put("interactive", false).toString());
        } catch (Exception e) {
            return 0;
        }
        JSONArray toc;
        try {
            JSONObject r = new JSONObject(res);
            toc = r.optBoolean("ok") ? r.optJSONArray("value") : null;
        } catch (Exception e) {
            toc = null;
        }
        long now = System.currentTimeMillis();
        int added = 0;
        String title = o.optString("title");
        try {
            synchronized (LOCK) {
                JSONObject cur = read(c);
                JSONObject st = cur.optJSONObject("stories");
                JSONObject s = st == null ? null : st.optJSONObject(id);
                if (s == null) return 0;
                if (toc == null) {
                    // không đọc được mục lục (mất mạng, trang đòi xác minh): thử lại ở lần chạy sau, không tính là đã kiểm tra hôm nay
                    return 0;
                }
                JSONArray urls = s.optJSONArray("urls");
                if (urls == null) urls = new JSONArray();
                HashSet<String> known = new HashSet<>();
                for (int k = 0; k < urls.length(); k++) known.add(urls.optString(k));
                int base = s.optInt("count", urls.length());
                JSONArray items = new JSONArray();
                List<Downloader.Ch> chs = new ArrayList<>();
                for (int k = 0; k < toc.length(); k++) {
                    JSONObject t = toc.getJSONObject(k);
                    String u = t.optString("url");
                    if (u.isEmpty() || known.contains(u)) continue;
                    int idx = base + added++;
                    known.add(u);
                    urls.put(u);
                    items.put(new JSONObject().put("i", idx).put("u", u).put("t", t.optString("title")));
                    chs.add(new Downloader.Ch(idx, u, t.optString("title")));
                }
                s.put("urls", urls);
                s.put("count", base + added);
                s.put("last", now);
                write(c, cur);
                if (added > 0) {
                    Staged.putToc(c, id, items);
                    Downloader.get(c).add(id, title, new int[] { 3000, 5000 }, chs);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "check " + id, e);
            return 0;
        }
        if (added > 0) notifyNew(c, id, title, added);
        return added;
    }

    private static void notifyNew(Context c, String id, String title, int n) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = c.getSystemService(NotificationManager.class);
                if (nm.getNotificationChannel(CHANNEL) == null) {
                    NotificationChannel ch = new NotificationChannel(CHANNEL, Strings.get(c, "updChannel", "Chương mới"), NotificationManager.IMPORTANCE_DEFAULT);
                    ch.setSound(null, null);
                    nm.createNotificationChannel(ch);
                }
            }
            Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
            PendingIntent pi = open == null ? null : PendingIntent.getActivity(c, 7, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher_monochrome)
                .setLargeIcon(WorkService.appIcon(c))
                .setContentTitle(title)
                .setContentText(Strings.get(c, "updNotifText", "Có %d chương mới, đang tự tải xuống", n))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT);
            if (pi != null) b.setContentIntent(pi);
            NotificationManagerCompat.from(c).notify(("upd:" + id).hashCode(), b.build());
        } catch (SecurityException e) {
            // chưa có quyền gửi thông báo (Android 13+): bỏ qua
        } catch (Exception e) {
            Log.w(TAG, "notify", e);
        }
    }
}
