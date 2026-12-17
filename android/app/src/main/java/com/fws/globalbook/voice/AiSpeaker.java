package com.fws.globalbook.voice;

import com.fws.globalbook.AiVoice;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * Phát giọng đọc AI ({@link KorvaTts}) cho TtsPlayer: một luồng tổng hợp (tổng hợp sẵn câu kế tiếp trong lúc đọc câu hiện tại)
 * và một luồng phát (AudioTrack PCM float). Mỗi lệnh speak / stop tăng `gen`, câu cũ đang tổng hợp / phát bị bỏ.
 */
public final class AiSpeaker implements AiVoice {

    private final Context ctx;
    private final ExecutorService synthExec = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "gb-ai-tts");
        t.setPriority(Thread.NORM_PRIORITY - 1);
        return t;
    });
    private final ExecutorService playExec = Executors.newSingleThreadExecutor(r -> new Thread(r, "gb-ai-play"));
    /** câu đã / đang tổng hợp (khoá: giọng|tốc độ|bước|chữ), giữ tối đa 4 */
    private final LinkedHashMap<String, Future<float[]>> cache = new LinkedHashMap<String, Future<float[]>>(8, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Future<float[]>> e) {
            return size() > 4;
        }
    };
    private volatile int gen = 0;
    private AudioTrack track;
    private int trackRate = 0;

    public AiSpeaker(Context c) {
        ctx = c.getApplicationContext();
    }

    private static String key(String text, String voice, float speed, int steps) {
        return voice + "|" + speed + "|" + steps + "|" + text;
    }

    private synchronized Future<float[]> future(String text, String voice, float speed, int steps) {
        String k = key(text, voice, speed, steps);
        Future<float[]> f = cache.get(k);
        if (f == null) {
            f = synthExec.submit(() -> KorvaTts.get(ctx).synth(text, voice, speed, steps));
            cache.put(k, f);
        }
        return f;
    }

    /** Đọc `text`; `next` (có thể null) được tổng hợp sẵn ngay sau đó. */
    @Override
    public void speak(String text, String next, String voice, float speed, int steps, String id, Done cb) {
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
        final Future<float[]> f = future(text, voice, speed, steps);
        if (next != null && !next.isEmpty()) future(next, voice, speed, steps);
        playExec.submit(() -> {
            float[] pcm;
            try {
                pcm = f.get();
            } catch (Exception e) {
                KorvaTts.log("synth failed", e);
                if (my == gen) cb.done(id, false);
                return;
            }
            if (my != gen) return;
            play(pcm, my);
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
