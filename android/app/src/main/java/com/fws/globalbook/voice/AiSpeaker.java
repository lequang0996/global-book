package com.fws.globalbook.voice;

import com.fws.globalbook.AiVoice;

import android.content.Context;
import android.util.Log;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Phát giọng đọc AI ({@link KorvaTts}) cho TtsPlayer: một luồng tổng hợp (tổng hợp sẵn vài câu kế tiếp trong lúc đọc câu hiện tại)
 * và một luồng phát (AudioTrack PCM float). Mỗi lệnh speak / stop tăng `gen`, câu cũ đang tổng hợp / phát bị bỏ.
 * Chất lượng (số bước khử nhiễu) tự giảm khi máy tổng hợp không kịp tốc độ đọc (vd. 2x): đo thời gian tổng hợp / độ dài âm thanh
 * của từng câu, chọn số bước lớn nhất (không quá mức người dùng chọn) mà máy vẫn tổng hợp nhanh hơn ~70% thời gian đọc,
 * để không có khoảng lặng chờ giữa các câu.
 */
public final class AiSpeaker implements AiVoice {

    private final Context ctx;
    private final ExecutorService synthExec = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "gb-ai-tts");
        t.setPriority(Thread.NORM_PRIORITY - 1);
        return t;
    });
    private final ExecutorService playExec = Executors.newSingleThreadExecutor(r -> new Thread(r, "gb-ai-play"));
    private static final String TAG = "GbAi";
    /** câu đã / đang tổng hợp (khoá: giọng|tốc độ|bước chọn|chữ), giữ tối đa 8 */
    private final LinkedHashMap<String, Future<float[]>> cache = new LinkedHashMap<String, Future<float[]>>(16, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Future<float[]>> e) {
            return size() > 8;
        }
    };
    /**
     * thời gian tổng hợp / độ dài âm thanh cho MỖI bước (+2 bước cho phần cố định: độ dài, mã hoá chữ, vocoder), trung bình trượt.
     * Lưu lại trên máy (SharedPreferences gb_ai): lần sau câu đầu đã chọn đúng số bước. Đo trên Redmi: 16 bước = 1,8 lần thời gian đọc
     * (không kịp cả ở 1x), 4 bước ≈ 0,5: chưa có số đo thì câu đầu dùng tối đa 4 bước (không phải chờ ~20 giây mới có tiếng).
     */
    private static volatile float rtfPerStep = -1;
    /** câu trước phát xong lúc nào (đo khoảng lặng chờ tổng hợp) */
    private volatile long lastEnd = 0;
    private volatile int gen = 0;
    private AudioTrack track;
    private int trackRate = 0;

    public AiSpeaker(Context c) {
        ctx = c.getApplicationContext();
    }

    private static String key(String text, String voice, float speed, int steps) {
        return voice + "|" + speed + "|" + steps + "|" + text;
    }

    /** Số bước dùng cho câu sắp tổng hợp: lớn nhất trong {mức chọn, 8, 4, 2} mà máy tổng hợp kịp (≤ 70% thời gian đọc). */
    private int effSteps(int want) {
        if (rtfPerStep < 0) rtfPerStep = ctx.getSharedPreferences("gb_ai", Context.MODE_PRIVATE).getFloat("rtf", 0);
        float r = rtfPerStep;
        if (r <= 0) return Math.min(want, 4);
        int s = want;
        while (s > 2 && r * (s + 2) > 0.7f) s = s > 8 ? 8 : s / 2;
        return s;
    }

    private synchronized Future<float[]> future(String text, String voice, float speed, int want) {
        String k = key(text, voice, speed, want);
        Future<float[]> f = cache.get(k);
        if (f == null) {
            f = synthExec.submit(() -> {
                int steps = effSteps(want);
                long t0 = System.currentTimeMillis();
                float[] pcm = KorvaTts.get(ctx).synth(text, voice, speed, steps);
                long ms = System.currentTimeMillis() - t0;
                int rate = KorvaTts.get(ctx).sampleRate;
                long audio = pcm.length * 1000L / Math.max(1, rate);
                if (audio > 300) {
                    float per = (float) ms / audio / (steps + 2);
                    rtfPerStep = rtfPerStep <= 0 ? per : rtfPerStep * 0.7f + per * 0.3f;
                    ctx.getSharedPreferences("gb_ai", Context.MODE_PRIVATE).edit().putFloat("rtf", rtfPerStep).apply();
                }
                Log.i(TAG, "synth steps=" + steps + "/" + want + " speed=" + speed + " chars=" + text.length() + " ms=" + ms + " audio=" + audio + " rtf=" + (audio > 0 ? String.format(java.util.Locale.US, "%.2f", (float) ms / audio) : "-"));
                return pcm;
            });
            cache.put(k, f);
        }
        return f;
    }

    /** Đọc `text`; `next` (có thể null) được tổng hợp sẵn ngay sau đó. */
    @Override
    public void speak(String text, String[] next, String voice, float speed, int steps, String id, Done cb) {
        final int my = ++gen;
        AudioTrack old = track;
        if (old != null) {
            // câu đang phát (nhảy câu): bỏ phần đã ghi vào bộ đệm
            try {
                old.pause();
                old.flush();
            } catch (Exception ignored) {
            }
        }
        final Future<float[]> f;
        synchronized (this) {
            // nhảy câu / đổi chương: bỏ các câu xếp sẵn không còn cần (chưa chạy thì không tổng hợp nữa)
            HashSet<String> want = new HashSet<>();
            want.add(key(text, voice, speed, steps));
            if (next != null) for (String n : next) if (n != null && !n.isEmpty()) want.add(key(n, voice, speed, steps));
            Iterator<Map.Entry<String, Future<float[]>>> it = cache.entrySet().iterator();
            while (it.hasNext()) {
                Map.Entry<String, Future<float[]>> e = it.next();
                if (!want.contains(e.getKey()) && !e.getValue().isDone()) {
                    e.getValue().cancel(false);
                    it.remove();
                }
            }
            f = future(text, voice, speed, steps);
            if (next != null) for (String n : next) if (n != null && !n.isEmpty()) future(n, voice, speed, steps);
        }
        final boolean seq = lastEnd > 0 && System.currentTimeMillis() - lastEnd < 1000; // câu liền sau câu vừa đọc
        playExec.submit(() -> {
            float[] pcm;
            long w0 = System.currentTimeMillis();
            try {
                pcm = f.get();
            } catch (Exception e) {
                KorvaTts.log("synth failed", e);
                if (my == gen) cb.done(id, false);
                return;
            }
            if (my != gen) return;
            long wait = System.currentTimeMillis() - w0;
            if (seq && wait > 150) Log.w(TAG, "gap " + wait + "ms (synth slower than speech)");
            play(pcm, my);
            lastEnd = System.currentTimeMillis();
            if (my == gen) cb.done(id, true);
        });
    }

    private void play(float[] pcm, int my) {
        int rate;
        try {
            rate = KorvaTts.get(ctx).sampleRate;
        } catch (Exception e) {
            return;
        }
        AudioTrack t = ensureTrack(rate);
        if (t == null || pcm.length == 0) return;
        t.play();
        int written = 0;
        int step = rate / 10; // ghi từng 0,1 giây để dừng được ngay
        while (written < pcm.length && my == gen) {
            int n = Math.min(step, pcm.length - written);
            int r = t.write(pcm, written, n, AudioTrack.WRITE_BLOCKING);
            if (r <= 0) break;
            written += r;
        }
        // chờ phát hết phần đã ghi
        long end = System.currentTimeMillis() + 2000L + (long) pcm.length * 1000 / rate;
        while (my == gen && System.currentTimeMillis() < end) {
            int head = t.getPlaybackHeadPosition();
            if (head >= written - 32) break;
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                return;
            }
        }
        // vị trí phát đếm từ lúc play(): pause + flush đặt lại về 0 cho câu sau (track vẫn mở, không có tiếng tách)
        try {
            t.pause();
            t.flush();
        } catch (Exception ignored) {
        }
    }

    private synchronized AudioTrack ensureTrack(int rate) {
        if (track != null && trackRate == rate) return track;
        if (track != null) track.release();
        int min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT);
        track = new AudioTrack.Builder()
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(Math.max(min, rate * 4 / 2))
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build();
        trackRate = rate;
        return track;
    }

    /** Dừng câu đang đọc (tạm dừng / nhảy câu / dừng hẳn). */
    @Override
    public void stop() {
        gen++;
        lastEnd = 0;
        AudioTrack t = track;
        if (t != null) {
            try {
                t.pause();
                t.flush();
            } catch (Exception ignored) {
            }
        }
    }

    /** Bỏ hẳn (đổi sang giọng của máy): giải phóng AudioTrack và model. */
    @Override
    public void shutdown() {
        stop();
        synchronized (this) {
            cache.clear();
            if (track != null) {
                track.release();
                track = null;
            }
        }
        synthExec.submit(KorvaTts::release);
    }
}
