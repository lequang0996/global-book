package com.fws.globalbook;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.util.LinkedHashMap;

/**
 * Dịch vụ nền (foreground service, loại dataSync) khi app đang tải chương (Downloader, code Android) hoặc biên tập (JS):
 * giữ tiến trình hoạt động, hiện thông báo có icon của app. Mỗi bên bật / tắt phần việc của mình bằng {@link #set};
 * dịch vụ chạy khi còn ít nhất một bên cần.
 */
public class WorkService extends Service {

    static final String CHANNEL = "background_work";
    static final int NOTIF_ID = 4109;
    static final String ACTION_STOP = "com.fws.globalbook.work.STOP";
    private static final String TAG = "GbWork";
    private PowerManager.WakeLock wakeLock;

    /** Việc đang cần dịch vụ: "dl" (hàng tải của code Android), "edit" (biên tập, JS). */
    private static final LinkedHashMap<String, String[]> owners = new LinkedHashMap<>();
    /** dịch vụ đang chạy ở chế độ foreground: chỉ cần cập nhật thông báo, không khởi động lại */
    private static volatile boolean running = false;

    /**
     * Bật / tắt phần việc của một bên; thông báo hiện chữ của bên mới nhất. Không bật được (Android 12+ cấm khởi động dịch vụ
     * nền khi app ở nền) thì bỏ qua: việc vẫn chạy trong tiến trình.
     */
    static void set(Context c, String owner, boolean on, String title, String text) {
        boolean start;
        String[] last = null;
        synchronized (owners) {
            if (on) owners.put(owner, new String[] { title, text });
            else owners.remove(owner);
            start = !owners.isEmpty();
            for (String[] v : owners.values()) last = v;
        }
        try {
            if (start && running) {
                // đã chạy: chỉ đổi chữ trên thông báo
                NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
                nm.notify(NOTIF_ID, build(c, last[0], last[1]));
                return;
            }
            Intent i = new Intent(c, WorkService.class);
            if (start) {
                i.putExtra("title", last[0]);
                i.putExtra("text", last[1]);
                ContextCompat.startForegroundService(c, i);
            } else if (running) {
                // không gọi stopService: dịch vụ chưa kịp startForeground thì Android giết app; gửi lệnh để dịch vụ tự dừng
                i.setAction(ACTION_STOP);
                c.startService(i);
            }
        } catch (Exception e) {
            Log.w(TAG, "service " + (start ? "start" : "stop") + " failed: " + e);
        }
    }

    private static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Tải / biên tập nền · Background work", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            ch.setSound(null, null);
            nm.createNotificationChannel(ch);
        }
    }

    static Notification build(Context c, String title, String text) {
        ensureChannel(c);
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        PendingIntent content = open == null ? null : PendingIntent.getActivity(c, 2, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher_monochrome)
            .setLargeIcon(appIcon(c))
            .setContentTitle(title == null || title.isEmpty() ? c.getString(R.string.app_name) : title)
            .setContentText(text == null ? "" : text)
            .setSubText(c.getString(R.string.app_name))
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setPriority(NotificationCompat.PRIORITY_LOW);
        if (content != null) b.setContentIntent(content);
        return b.build();
    }

    private static Bitmap icon;

    /** Icon màu của app (hiện bên phải thông báo), 128 px. */
    static synchronized Bitmap appIcon(Context c) {
        if (icon != null) return icon;
        try {
            Drawable d = c.getPackageManager().getApplicationIcon(c.getPackageName());
            int size = 128;
            Bitmap b = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas cv = new Canvas(b);
            d.setBounds(0, 0, size, size);
            d.draw(cv);
            icon = b;
        } catch (Exception e) {
            return null;
        }
        return icon;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "GlobalBook:work");
        wakeLock.setReferenceCounted(false);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String title = intent != null ? intent.getStringExtra("title") : null;
        String text = intent != null ? intent.getStringExtra("text") : null;
        Notification n = build(this, title, text);
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC : 0;
        try {
            ServiceCompat.startForeground(this, NOTIF_ID, n, type);
        } catch (Exception e) {
            // Android 15: hết hạn mức dataSync trong ngày hoặc không được chạy từ nền -> bỏ qua
            running = false;
            stopSelf();
            return START_NOT_STICKY;
        }
        boolean stop = intent != null && ACTION_STOP.equals(intent.getAction());
        synchronized (owners) {
            if (!stop && owners.isEmpty()) stop = true; // mọi bên đã tắt trong lúc dịch vụ khởi động
        }
        if (stop) {
            // tắt: đã gọi startForeground ở trên (bắt buộc sau startForegroundService) rồi mới dừng
            running = false;
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        running = true;
        // giữ CPU chạy khi tắt màn hình; nhả khi dịch vụ dừng (hết việc), tối đa 3 giờ một lần bật
        if (!wakeLock.isHeld()) wakeLock.acquire(3 * 60 * 60 * 1000L);
        return START_NOT_STICKY;
    }

    /** Android 15: dịch vụ dataSync chạy quá hạn mức (6 giờ / ngày) -> phải dừng. */
    @Override
    public void onTimeout(int startId, int fgsType) {
        running = false;
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = false;
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }
}
