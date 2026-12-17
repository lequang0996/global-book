package com.fws.globalbook;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Locale;
import java.util.Set;

/**
 * Vòng đọc TTS chạy trong code Android (giống các app đọc truyện như vBook), không phụ thuộc JS của WebView:
 * đọc từng câu của chương, đọc xong tự sang chương kế (JS nạp sẵn bằng setNext), giữ quyền phát âm thanh (audio focus)
 * và MediaSession như app nghe nhạc. Nhờ vậy HyperOS/MIUI (Greeze) không đóng băng app khi chạy nền.
 * Vị trí đang đọc lưu ngay sau mỗi câu (SharedPreferences) để app bị tắt vẫn nghe tiếp đúng chỗ.
 */
public class TtsPlayer {
    private static final String TAG = "GbTts";

    interface Events {
        void emit(String event, JSObject data);
    }

    static class Chapter {
        String key = "";
        String title = "";
        String[] texts = new String[0];
        int[] lines = new int[0];

        static Chapter fromJson(org.json.JSONObject o) {
            Chapter ch = new Chapter();
            ch.key = o.optString("key", "");
            ch.title = o.optString("title", "");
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
    }

    // ------------------------------------------------------------------ tự nạp chương kế từ file
    // Đo trên Redmi (HyperOS): tắt màn hình ~2 phút là JS trong WebView bị dừng hẳn, không nạp bù được chương nào.
    // JS (khi còn chạy) ghi sẵn nội dung các chương kế ra files/tts/<truyện>/<idx>.<bản>.json; Android tự nạp
    // liên tục 2 chương kế từ các file đó (không cần JS), hết file thì mới nhờ JS (needNext).
    private static final int AHEAD = 2;
    private String bookId = "";
    private String bookTab = "";
    private int[] order = new int[0];

    static String safe(String s) {
        return s == null ? "" : s.replaceAll("[^A-Za-z0-9_-]", "_");
    }

    static java.io.File bookDir(Context c, String story) {
        return new java.io.File(new java.io.File(c.getFilesDir(), "tts"), safe(story));
    }

    /** JS ghi một chương (đã chia câu) cho Android đọc khi JS bị dừng. */
    static void store(Context c, String story, int idx, String tab, String json) {
        try {
            java.io.File dir = bookDir(c, story);
            if (!dir.isDirectory() && !dir.mkdirs()) return;
            java.io.File f = new java.io.File(dir, idx + "." + safe(tab) + ".json");
            java.io.File tmp = new java.io.File(dir, idx + "." + safe(tab) + ".tmp");
            try (java.io.FileOutputStream out = new java.io.FileOutputStream(tmp)) {
                out.write(json.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            }
            if (!tmp.renameTo(f)) tmp.delete();
        } catch (Exception e) {
            Log.w(TAG, "store chapter", e);
        }
    }

    /** Truyện đang nghe: thứ tự chương + bản đang nghe; xoá file của truyện khác (chỉ giữ truyện đang nghe). */
    void setBook(String story, String tab, int[] ord) {
        bookId = story == null ? "" : story;
        bookTab = tab == null ? "" : tab;
        order = ord == null ? new int[0] : ord;
        Log.i(TAG, "setBook " + bookId + " tab=" + bookTab + " chapters=" + order.length);
        java.io.File root = new java.io.File(ctx.getFilesDir(), "tts");
        java.io.File[] all = root.listFiles();
        if (all != null) for (java.io.File d : all) {
            if (d.getName().equals(safe(bookId))) continue;
            java.io.File[] fs = d.listFiles();
            if (fs != null) for (java.io.File f : fs) f.delete();
            d.delete();
        }
    }

    private static int idxOf(String key) {
        String[] p = key == null ? new String[0] : key.split("\\|");
        try {
            return p.length >= 2 ? Integer.parseInt(p[1]) : -1;
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private Chapter loadFile(int idx) {
        String[] tabs = "edit".equals(bookTab) ? new String[] { "edit", "convert" } : new String[] { bookTab };
        for (String tb : tabs) {
            java.io.File f = new java.io.File(bookDir(ctx, bookId), idx + "." + safe(tb) + ".json");
            if (!f.isFile()) continue;
            try {
                byte[] b = new byte[(int) f.length()];
                try (java.io.DataInputStream in = new java.io.DataInputStream(new java.io.FileInputStream(f))) {
                    in.readFully(b);
                }
                Chapter ch = Chapter.fromJson(new org.json.JSONObject(new String(b, java.nio.charset.StandardCharsets.UTF_8)));
                if (ch.texts.length > 0) return ch;
            } catch (Exception e) {
                Log.w(TAG, "read " + f.getName(), e);
            }
        }
        return null;
    }

    /** Giữ đủ AHEAD chương kế trong hàng đợi bằng file JS đã ghi sẵn. */
    private void fillFromFiles() {
        if (order.length == 0 || bookId.isEmpty() || cur == null) return;
        while (queue.size() < AHEAD) {
            String last = queue.isEmpty() ? cur.key : queue.get(queue.size() - 1).key;
            if (last == null || !last.startsWith(bookId + "|")) return;
            int li = idxOf(last);
            int p = -1;
            for (int i = 0; i < order.length; i++) if (order[i] == li) { p = i; break; }
            if (p < 0 || p + 1 >= order.length) return;
            Chapter ch = loadFile(order[p + 1]);
            if (ch == null) {
                Log.i(TAG, "file missing idx=" + order[p + 1]);
                return;
            }
            queue.add(ch);
            Log.i(TAG, "fill from file " + ch.key + " queue=" + queue.size());
        }
    }

    private static TtsPlayer instance;

    static synchronized TtsPlayer get(Context ctx) {
        if (instance == null) instance = new TtsPlayer(ctx.getApplicationContext());
        return instance;
    }

    static TtsPlayer peek() {
        return instance;
    }

    private final Context ctx;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final SharedPreferences prefs;
    private final AudioManager audio;
    private TextToSpeech tts;
    private boolean ready = false;
    private boolean initFailed = false;
    private Runnable pendingStart;

    Events events;
    private Chapter cur = new Chapter();
    /** các chương kế tiếp JS nạp sẵn (tự đọc tiếp khi JS bị hệ thống tạm dừng) */
    private final ArrayList<Chapter> queue = new ArrayList<>();
    private int pos = 0;
    private boolean playing = false;
    private boolean active = false; // đang có phiên nghe (đang đọc hoặc tạm dừng)
    private int token = 0;
    private String lang = "vi-VN";
    private float rate = 1f;
    private float pitch = 1f;
    private int voice = -1;
    private long sleepAt = 0; // hết giờ hẹn: đọc nốt chương rồi dừng
    private boolean stopAtEnd = false;
    private boolean autoNext = true;
    private String notifText = "";
    /** giọng AI (KorvaTTS, gói Pro): tên giọng, rỗng = giọng TTS của máy */
    private String aiVoice = "";
    private int aiSteps = 8;
    private AiVoice ai;
    private int aiFails = 0;

    private AudioFocusRequest focusReq;
    private boolean hasFocus = false;
    private boolean pausedByFocus = false;
    private MediaSessionCompat session;

    private TtsPlayer(Context ctx) {
        this.ctx = ctx;
        prefs = ctx.getSharedPreferences("gb_tts", Context.MODE_PRIVATE);
        audio = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
    }

    // ------------------------------------------------------------------ khởi tạo engine
    private void ensureTts(Runnable then) {
        if (ready) {
            then.run();
            return;
        }
        pendingStart = then;
        if (tts != null && !initFailed) return;
        initFailed = false;
        tts = new TextToSpeech(ctx, status -> main.post(() -> {
            Log.i(TAG, "tts init status=" + status);
            if (status != TextToSpeech.SUCCESS) {
                initFailed = true;
                emit("error", new JSObject().put("message", "TTS_INIT"));
                return;
            }
            ready = true;
            tts.setAudioAttributes(
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
            );
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override
                public void onStart(String id) {}

                @Override
                public void onDone(String id) {
                    main.post(() -> onUtteranceEnd(id));
                }

                @Override
                public void onError(String id) {
                    Log.w(TAG, "tts onError " + id);
                    main.post(() -> onUtteranceEnd(id));
                }

                @Override
                public void onError(String id, int code) {
                    Log.w(TAG, "tts onError " + id + " code=" + code);
                    main.post(() -> onUtteranceEnd(id));
                }

                @Override
                public void onStop(String id, boolean interrupted) {}
            });
            Runnable r = pendingStart;
            pendingStart = null;
            if (r != null) r.run();
        }));
    }

    // ------------------------------------------------------------------ lệnh từ JS
    void setAi(String voice, int steps) {
        String v = voice == null ? "" : voice;
        if (!v.equals(aiVoice)) {
            if (v.isEmpty() && ai != null) {
                ai.shutdown();
                ai = null;
            }
            aiFails = 0;
        }
        aiVoice = v;
        aiSteps = Math.max(2, Math.min(32, steps));
    }

    private boolean useAi() {
        return !aiVoice.isEmpty() && aiFails < 3 && VoiceFiles.installed(ctx) && VoiceModule.installed(ctx);
    }

    /** Bắt đầu đọc câu hiện tại bằng giọng AI hoặc giọng của máy. */
    private void begin() {
        if (useAi()) main.post(this::speakCurrent);
        else ensureTts(this::speakCurrent);
    }

    void setOptions(String lang, float rate, float pitch, int voice, boolean autoNext) {
        if (lang != null && !lang.isEmpty()) this.lang = lang;
        this.rate = rate > 0 ? rate : 1f;
        this.pitch = pitch > 0 ? pitch : 1f;
        this.voice = voice;
        this.autoNext = autoNext;
    }

    void setNotifText(String text) {
        if (text != null) notifText = text;
    }

    void play(Chapter ch, int start) {
        Log.i(TAG, "play " + ch.key + " start=" + start + " len=" + ch.texts.length);
        cur = ch;
        queue.clear();
        pos = Math.max(0, Math.min(start, Math.max(0, ch.texts.length - 1)));
        stopAtEnd = false;
        active = true;
        playing = true;
        pausedByFocus = false;
        startService();
        requestFocus();
        updateSession();
        begin();
    }

    void setQueue(ArrayList<Chapter> list) {
        StringBuilder b = new StringBuilder();
        for (Chapter c : list) b.append(c.key).append(',');
        Log.i(TAG, "setQueue " + list.size() + " [" + b + "] cur=" + (cur != null ? cur.key : "-") + " pos=" + pos);
        queue.clear();
        queue.addAll(list);
    }

    void pause() {
        if (!active || !playing) return;
        Log.i(TAG, "pause", new Throwable("caller"));
        playing = false;
        token++;
        if (tts != null) tts.stop();
        if (ai != null) ai.stop();
        saveResume();
        updateSession();
        updateNotif();
        emitState();
    }

    void resume() {
        if (!active || playing) return;
        Log.i(TAG, "resume");
        playing = true;
        pausedByFocus = false;
        requestFocus();
        updateSession();
        updateNotif();
        emitState();
        begin();
    }

    void seek(int p) {
        if (!active || cur.texts.length == 0) return;
        pos = Math.max(0, Math.min(cur.texts.length - 1, p));
        if (playing) begin();
        else emitSeg();
    }

    /** Sang chương kế đã nạp sẵn; chưa có thì nhờ JS (lệnh next). */
    void nextChapter() {
        if (!active) return;
        if (!queue.isEmpty()) {
            switchToNext();
            if (playing) begin();
        } else emit("control", new JSObject().put("cmd", "next"));
    }

    void stop() {
        boolean was = active;
        if (was) Log.i(TAG, "stop", new Throwable("caller"));
        token++;
        active = false;
        playing = false;
        queue.clear();
        if (tts != null) tts.stop();
        if (ai != null) {
            // dừng hẳn: trả bộ nhớ của model giọng AI (Play: giữ RSS thấp), nghe lại thì nạp lại
            ai.shutdown();
            ai = null;
        }
        if (was) saveResume();
        abandonFocus();
        releaseSession();
        // dừng qua lệnh (dịch vụ gọi startForeground trước rồi mới dừng), tránh ForegroundServiceDidNotStartInTimeException
        if (was) {
            try {
                ctx.startService(new Intent(ctx, ReaderAudioService.class).setAction(ReaderAudioService.ACTION_STOP));
            } catch (Exception e) {
                ctx.stopService(new Intent(ctx, ReaderAudioService.class));
            }
        }
        if (was) emitState();
    }

    void setSleep(long at, boolean chapter) {
        sleepAt = at;
        stopAtEnd = chapter;
    }

    JSObject state() {
        JSObject o = new JSObject();
        o.put("active", active);
        o.put("playing", playing);
        o.put("key", active ? cur.key : prefs.getString("key", ""));
        o.put("pos", pos);
        o.put("line", active && pos < cur.lines.length ? cur.lines[pos] : prefs.getInt("line", -1));
        o.put("title", cur.title);
        o.put("savedKey", prefs.getString("key", ""));
        o.put("savedLine", prefs.getInt("line", -1));
        return o;
    }

    boolean isPlaying() {
        return playing;
    }

    String title() {
        return cur.title;
    }

    String notifText() {
        return notifText;
    }

    // ------------------------------------------------------------------ vòng đọc
    private void speakCurrent() {
        boolean aiOn = useAi();
        if (!active || !playing || (!aiOn && tts == null)) return;
        if (!aiOn && !ready) {
            ensureTts(this::speakCurrent);
            return;
        }
        if (pos >= cur.texts.length) {
            chapterEnd();
            return;
        }
        if (pos % 25 == 0) Log.i(TAG, "speak " + cur.key + " " + pos + "/" + cur.texts.length + " ai=" + aiOn + " queue=" + queue.size());
        watchdog(token + 1);
        if (sleepAt > 0 && System.currentTimeMillis() >= sleepAt) {
            sleepAt = 0;
            stopAtEnd = true;
            emit("sleep", new JSObject().put("chapter", true));
        }
        int my = ++token;
        if (aiOn) {
            if (tts != null) tts.stop();
            if (ai == null) ai = VoiceModule.create(ctx);
            if (ai == null) {
                aiFails = 3;
                emit("error", new JSObject().put("message", "AI_VOICE"));
                begin();
                return;
            }
            saveResume();
            emitSeg();
            String next = pos + 1 < cur.texts.length ? cur.texts[pos + 1] : (!queue.isEmpty() && queue.get(0).texts.length > 0 ? queue.get(0).texts[0] : null);
            final String id = my + "#" + pos;
            ai.speak(cur.texts[pos], next, aiVoice, rate, aiSteps, id, (doneId, ok) -> main.post(() -> {
                if (!ok) {
                    // lỗi tổng hợp: 3 lần liên tiếp thì đọc tiếp bằng giọng của máy
                    if (++aiFails >= 3) emit("error", new JSObject().put("message", "AI_VOICE"));
                } else aiFails = 0;
                onUtteranceEnd(doneId);
            }));
            return;
        }
        applyVoice();
        Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1f);
        saveResume();
        emitSeg();
        tts.speak(cur.texts[pos], TextToSpeech.QUEUE_FLUSH, params, my + "#" + pos);
    }

    private void onUtteranceEnd(String id) {
        if (id == null || !active || !playing) return;
        int hash = id.indexOf('#');
        if (hash < 0) return;
        int my;
        try {
            my = Integer.parseInt(id.substring(0, hash));
        } catch (NumberFormatException e) {
            return;
        }
        if (my != token) return; // câu cũ (đã nhảy / tạm dừng)
        pos++;
        speakCurrent();
    }

    private void chapterEnd() {
        Log.i(TAG, "chapterEnd " + cur.key + " queue=" + queue.size() + " autoNext=" + autoNext + " stopAtEnd=" + stopAtEnd);
        if (stopAtEnd) {
            stopAtEnd = false;
            emit("end", new JSObject().put("reason", "sleep"));
            stop();
            return;
        }
        if (autoNext) fillFromFiles();
        if (autoNext && !queue.isEmpty()) {
            switchToNext();
            speakCurrent();
            return;
        }
        if (autoNext) {
            // JS chưa kịp nạp chương kế: nhờ JS nạp rồi gọi play. Tắt màn hình lâu, hệ thống có thể tạm dừng WebView (JS không chạy):
            // vẫn giữ phiên nghe tới 10 phút (sự kiện được giữ, mở màn hình là JS nạp tiếp và đọc tiếp), quá thì mới dừng
            Log.i(TAG, "needNext " + cur.key);
            emit("needNext", new JSObject().put("key", cur.key));
            final String k = cur.key;
            main.postDelayed(() -> {
                if (active && playing && k.equals(cur.key) && pos >= cur.texts.length) {
                    Log.i(TAG, "end noNext " + k);
                    emit("end", new JSObject().put("reason", "noNext"));
                    stop();
                }
            }, 600000);
            return;
        }
        emit("end", new JSObject().put("reason", "done"));
        stop();
    }

    private void switchToNext() {
        cur = queue.remove(0);
        Log.i(TAG, "switch -> " + cur.key + " len=" + cur.texts.length + " queueLeft=" + queue.size());
        if (autoNext) fillFromFiles();
        pos = 0;
        JSObject o = new JSObject();
        o.put("key", cur.key);
        o.put("title", cur.title);
        emit("chapter", o);
        updateSession();
        updateNotif();
    }

    private void applyVoice() {
        try {
            tts.setLanguage(Locale.forLanguageTag(lang));
            tts.setSpeechRate(rate);
            tts.setPitch(pitch);
            if (voice >= 0) {
                // cùng thứ tự với plugin @capacitor-community/text-to-speech (sắp theo tên) để chỉ số giọng trong Cài đặt khớp
                Set<Voice> set = tts.getVoices();
                if (set != null) {
                    ArrayList<Voice> list = new ArrayList<>(set);
                    Collections.sort(list, (a, b) -> a.getName().compareTo(b.getName()));
                    if (voice < list.size()) tts.setVoice(list.get(voice));
                }
            }
        } catch (Exception ignored) {}
    }

    // ------------------------------------------------------------------ nhớ chỗ đang nghe
    private void saveResume() {
        if (cur.key.isEmpty() || cur.lines.length == 0) return;
        int p = Math.min(pos, cur.lines.length - 1);
        prefs.edit().putString("key", cur.key).putInt("line", cur.lines[p]).apply();
    }

    // ------------------------------------------------------------------ audio focus
    private final AudioManager.OnAudioFocusChangeListener focusListener = change -> main.post(() -> {
        Log.i(TAG, "focus change " + change + " playing=" + playing);
        if (change == AudioManager.AUDIOFOCUS_LOSS) {
            // app khác phát nhạc / video lâu dài: tạm dừng (bấm nghe lại để tiếp tục)
            hasFocus = false;
            pausedByFocus = false;
            pause();
        } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            // cuộc gọi, thông báo giọng nói…: tạm dừng, lấy lại quyền thì đọc tiếp
            if (playing) {
                pause();
                pausedByFocus = true;
            }
        } else if (change == AudioManager.AUDIOFOCUS_GAIN) {
            hasFocus = true;
            if (pausedByFocus) {
                pausedByFocus = false;
                resume();
            }
        }
    });

    private void requestFocus() {
        if (hasFocus) return;
        try {
            if (focusReq == null) {
                focusReq = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(
                        new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
                    )
                    .setOnAudioFocusChangeListener(focusListener, main)
                    .setWillPauseWhenDucked(false)
                    .build();
            }
            hasFocus = audio.requestAudioFocus(focusReq) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        } catch (Exception ignored) {}
    }

    private void abandonFocus() {
        try {
            if (focusReq != null) audio.abandonAudioFocusRequest(focusReq);
        } catch (Exception ignored) {}
        hasFocus = false;
        pausedByFocus = false;
    }

    // ------------------------------------------------------------------ MediaSession (nút tai nghe, màn hình khoá)
    MediaSessionCompat.Token sessionToken() {
        return session != null ? session.getSessionToken() : null;
    }

    private void updateSession() {
        try {
            if (session == null) {
                session = new MediaSessionCompat(ctx, "GlobalBookTts");
                session.setCallback(new MediaSessionCompat.Callback() {
                    @Override
                    public void onPlay() {
                        resume();
                    }

                    @Override
                    public void onPause() {
                        pause();
                    }

                    @Override
                    public void onStop() {
                        stop();
                    }

                    @Override
                    public void onSkipToNext() {
                        nextChapter();
                    }

                    @Override
                    public void onSkipToPrevious() {
                        emit("control", new JSObject().put("cmd", "prev"));
                    }
                });
            }
            session.setMetadata(
                new MediaMetadataCompat.Builder()
                    .putString(MediaMetadataCompat.METADATA_KEY_TITLE, cur.title)
                    .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, "Global Book")
                    .build()
            );
            session.setPlaybackState(
                new PlaybackStateCompat.Builder()
                    .setActions(
                        PlaybackStateCompat.ACTION_PLAY |
                        PlaybackStateCompat.ACTION_PAUSE |
                        PlaybackStateCompat.ACTION_PLAY_PAUSE |
                        PlaybackStateCompat.ACTION_STOP |
                        PlaybackStateCompat.ACTION_SKIP_TO_NEXT |
                        PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
                    )
                    .setState(playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1f)
                    .build()
            );
            session.setActive(true);
        } catch (Exception ignored) {}
    }

    private void releaseSession() {
        try {
            if (session != null) {
                session.setActive(false);
                session.release();
            }
        } catch (Exception ignored) {}
        session = null;
    }

    // ------------------------------------------------------------------ dịch vụ nền + thông báo
    private void startService() {
        try {
            Intent i = new Intent(ctx, ReaderAudioService.class).setAction(ReaderAudioService.ACTION_UPDATE);
            ContextCompat.startForegroundService(ctx, i);
        } catch (Exception ignored) {}
    }

    private void updateNotif() {
        if (!active) return;
        try {
            ctx.startService(new Intent(ctx, ReaderAudioService.class).setAction(ReaderAudioService.ACTION_UPDATE));
        } catch (Exception ignored) {}
    }

    // ------------------------------------------------------------------ sự kiện cho JS
    private void emitSeg() {
        JSObject o = new JSObject();
        o.put("key", cur.key);
        o.put("pos", pos);
        o.put("line", pos < cur.lines.length ? cur.lines[pos] : -1);
        emit("seg", o);
    }

    private void emitState() {
        emit("state", new JSObject().put("playing", playing).put("active", active));
    }

    /** Đo: câu đang đọc quá 90 giây chưa xong (giọng Google bị tắt / không gọi lại) thì ghi log. */
    private void watchdog(final int my) {
        main.postDelayed(() -> {
            if (active && playing && token == my) Log.w(TAG, "stuck: no utterance end after 90s at " + (cur != null ? cur.key : "-") + " pos=" + pos);
        }, 90000);
    }

    private void emit(String ev, JSObject data) {
        if (events != null) events.emit(ev, data);
    }
}
