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
import android.support.v4.media.session.MediaSessionCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/**
 * Dịch vụ nền (foreground service, loại mediaPlayback) giữ ứng dụng hoạt động khi nghe truyện
 * lúc tắt màn hình hoặc chuyển sang ứng dụng khác. Vòng đọc nằm ở TtsPlayer (code Android);
 * dịch vụ hiện thông báo kiểu trình phát nhạc (MediaStyle) có nút Chương trước / Tạm dừng / Chương sau / Dừng.
 */
public class ReaderAudioService extends Service {

    static final String CHANNEL = "reader_audio";
    static final int NOTIF_ID = 4107;
    static final String ACTION_UPDATE = "com.fws.globalbook.audio.UPDATE";
    static final String ACTION_CONTROL = "com.fws.globalbook.audio.CONTROL";
    static final String ACTION_STOP = "com.fws.globalbook.audio.STOP";

    private PowerManager.WakeLock wakeLock;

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
        TtsPlayer p = TtsPlayer.get(this);
        // luôn gọi startForeground trước (bắt buộc sau startForegroundService)
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0;
        try {
            ServiceCompat.startForeground(this, NOTIF_ID, build(p), type);
        } catch (Exception e) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            if (wakeLock.isHeld()) wakeLock.release();
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && ACTION_CONTROL.equals(intent.getAction())) {
            String cmd = intent.getStringExtra("cmd");
            if ("pause".equals(cmd)) p.pause();
            else if ("play".equals(cmd)) p.resume();
            else if ("next".equals(cmd)) p.nextChapter();
            else if ("prev".equals(cmd)) ReaderAudioPlugin.emit("prev");
            else if ("stop".equals(cmd)) {
                p.stop();
                return START_NOT_STICKY;
            }
        }
        if (p.isPlaying()) {
            if (!wakeLock.isHeld()) wakeLock.acquire(6 * 60 * 60 * 1000L);
        } else if (wakeLock.isHeld()) {
            wakeLock.release();
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        android.util.Log.i("GbTts", "service onTaskRemoved");
        // vuốt tắt app: dừng nghe (vị trí đã lưu sau mỗi câu)
        TtsPlayer p = TtsPlayer.peek();
        if (p != null) p.stop();
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        android.util.Log.i("GbTts", "service onDestroy");
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    private PendingIntent control(String cmd, int code) {
        Intent i = new Intent(this, ReaderAudioService.class).setAction(ACTION_CONTROL).putExtra("cmd", cmd);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification build(TtsPlayer p) {
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent content = open == null
            ? null
            : PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        boolean playing = p.isPlaying();
        String title = p.title();
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher_monochrome)
            .setLargeIcon(WorkService.appIcon(this))
            .setContentTitle(title == null || title.isEmpty() ? getString(R.string.app_name) : title)
            .setContentText(p.notifText())
            .setOnlyAlertOnce(true)
            .setOngoing(playing)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setDeleteIntent(control("stop", 16));
        if (content != null) b.setContentIntent(content);
        b.addAction(android.R.drawable.ic_media_previous, "⏮", control("prev", 11));
        if (playing) b.addAction(android.R.drawable.ic_media_pause, "⏸", control("pause", 12));
        else b.addAction(android.R.drawable.ic_media_play, "▶", control("play", 13));
        b.addAction(android.R.drawable.ic_media_next, "⏭", control("next", 14));
        b.addAction(android.R.drawable.ic_menu_close_clear_cancel, "✕", control("stop", 15));
        androidx.media.app.NotificationCompat.MediaStyle style = new androidx.media.app.NotificationCompat.MediaStyle().setShowActionsInCompactView(0, 1, 2);
        MediaSessionCompat.Token tok = p.sessionToken();
        if (tok != null) style.setMediaSession(tok);
        b.setStyle(style);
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
