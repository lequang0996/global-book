package com.fws.globalbook;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/**
 * Dịch vụ nền (foreground service, loại mediaPlayback) giữ ứng dụng hoạt động khi nghe truyện bằng TTS
 * lúc tắt màn hình hoặc chuyển sang ứng dụng khác. Hiện thông báo có nút Tạm dừng / Tiếp tục / Dừng.
 */
public class ReaderAudioService extends Service {

    static final String CHANNEL = "reader_audio";
    static final int NOTIF_ID = 4107;
    static final String ACTION_UPDATE = "com.fws.globalbook.audio.UPDATE";
    static final String ACTION_CONTROL = "com.fws.globalbook.audio.CONTROL";

    private PowerManager.WakeLock wakeLock;
    private String title = "";
    private String text = "";
    private boolean playing = true;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "GlobalBook:tts");
        wakeLock.setReferenceCounted(false);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_CONTROL.equals(intent.getAction())) {
            String cmd = intent.getStringExtra("cmd");
            ReaderAudioPlugin.emit(cmd);
            if ("stop".equals(cmd)) {
                stopSelf();
                return START_NOT_STICKY;
            }
            return START_NOT_STICKY;
        }
        if (intent != null) {
            if (intent.hasExtra("title")) title = intent.getStringExtra("title");
            if (intent.hasExtra("text")) text = intent.getStringExtra("text");
            playing = intent.getBooleanExtra("playing", true);
        }
        Notification n = build();
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0;
        ServiceCompat.startForeground(this, NOTIF_ID, n, type);
        if (playing) {
            if (!wakeLock.isHeld()) wakeLock.acquire(6 * 60 * 60 * 1000L);
        } else if (wakeLock.isHeld()) {
            wakeLock.release();
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        ReaderAudioPlugin.emit("stop");
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    private PendingIntent control(String cmd, int code) {
        Intent i = new Intent(this, ReaderAudioService.class).setAction(ACTION_CONTROL).putExtra("cmd", cmd);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification build() {
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent content = open == null
            ? null
            : PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher_monochrome)
            .setContentTitle(title == null || title.isEmpty() ? getString(R.string.app_name) : title)
            .setContentText(text)
            .setOnlyAlertOnce(true)
            .setOngoing(playing)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW);
        if (content != null) b.setContentIntent(content);
        b.addAction(0, "⏮", control("prev", 11));
        if (playing) b.addAction(0, "⏸", control("pause", 12));
        else b.addAction(0, "▶", control("play", 13));
        b.addAction(0, "⏭", control("next", 14));
        b.addAction(0, "✕", control("stop", 15));
        return b.build();
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Nghe truyện / Listening", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
    }
}
