package com.fws.globalbook;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import android.content.Context;
import android.util.Log;
import java.io.File;
import java.io.FileInputStream;
import java.nio.FloatBuffer;
import java.nio.LongBuffer;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Giọng đọc AI trên máy (gói Pro): KorvaTTS (dogenthq/KorvaTTS, Apache-2.0; kiến trúc Supertonic 3, flow-matching, 44,1 kHz),
 * chạy bằng ONNX Runtime của code Android. Giống cách vBook đọc bằng model AI chạy trên máy, không gửi chữ đi đâu.
 * Các bước cho mỗi câu (theo korvatts/tts.py): chữ -> mã ký tự (unicode_indexer, NFKD) -> duration_predictor -> text_encoder
 * -> lặp `steps` lần vector_estimator từ nhiễu Gauss -> vocoder -> sóng âm float 44,1 kHz.
 * File model ở files/korva/ (onnx/*.onnx, onnx/tts.json, onnx/unicode_indexer.json, voice_styles/*.json).
 */
final class KorvaTts {

    private static final String TAG = "GbKorva";
    static final String[] MODELS = { "duration_predictor", "text_encoder", "vector_estimator", "vocoder" };
    static final String[] VOICES = { "bao_kim", "khanh_vy", "ngoc_huyen", "phuong_linh", "quynh_nhu", "gia_bao", "hoang_nam", "huu_dat", "quang_huy", "thanh_phong" };

    static File dir(Context c) {
        return new File(c.getFilesDir(), "korva");
    }

    /** Đủ file model + ít nhất một giọng. */
    static boolean installed(Context c) {
        File d = new File(dir(c), "onnx");
        for (String m : MODELS) if (!new File(d, m + ".onnx").isFile()) return false;
        return new File(d, "tts.json").isFile() && new File(d, "unicode_indexer.json").isFile() && new File(dir(c), "voice_styles").isDirectory();
    }

    private static KorvaTts inst;

    /** Nạp model (lần đầu mất vài giây). Gọi trên luồng tổng hợp, không gọi trên luồng giao diện. */
    static synchronized KorvaTts get(Context c) throws Exception {
        if (inst == null) inst = new KorvaTts(c.getApplicationContext());
        return inst;
    }

    /** Giải phóng model (đổi sang giọng của máy / gỡ model) để trả bộ nhớ. */
    static synchronized void release() {
        if (inst == null) return;
        try {
            for (OrtSession s : inst.sessions.values()) s.close();
        } catch (Exception ignored) {
        }
        inst = null;
    }

    private final OrtEnvironment env = OrtEnvironment.getEnvironment();
    private final HashMap<String, OrtSession> sessions = new HashMap<>();
    private final int[] indexer;
    final int sampleRate;
    private final int chunk, latentDim;
    private final File root;
    private final HashMap<String, float[][]> styles = new HashMap<>(); // tên giọng -> {ttl, dp}
    private final HashMap<String, long[][]> styleDims = new HashMap<>();
    private final Random rnd = new Random(7);

    private KorvaTts(Context c) throws Exception {
        root = dir(c);
        File onnx = new File(root, "onnx");
        JSONObject cfg = new JSONObject(read(new File(onnx, "tts.json")));
        sampleRate = cfg.getJSONObject("ae").getInt("sample_rate");
        int base = cfg.getJSONObject("ae").getInt("base_chunk_size");
        int compress = cfg.getJSONObject("ttl").getInt("chunk_compress_factor");
        chunk = base * compress;
        latentDim = cfg.getJSONObject("ttl").getInt("latent_dim") * compress;
        JSONArray idx = new JSONArray(read(new File(onnx, "unicode_indexer.json")));
        indexer = new int[idx.length()];
        for (int i = 0; i < indexer.length; i++) indexer[i] = idx.getInt(i);
        OrtSession.SessionOptions so = new OrtSession.SessionOptions();
        // 2 luồng: đủ nhanh hơn thời gian đọc mà không chiếm hết CPU (pin)
        so.setIntraOpNumThreads(2);
        so.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
        for (String m : MODELS) sessions.put(m, env.createSession(new File(onnx, m + ".onnx").getPath(), so));
    }

    private static String read(File f) throws Exception {
        try (FileInputStream in = new FileInputStream(f)) {
            return new String(ScriptEngine.readAll(in), "UTF-8");
        }
    }

    private float[][] style(String voice) throws Exception {
        float[][] s = styles.get(voice);
        if (s != null) return s;
        File f = new File(new File(root, "voice_styles"), voice + ".json");
        if (!f.isFile()) throw new IllegalArgumentException("NO_VOICE " + voice);
        JSONObject o = new JSONObject(read(f));
        long[] dt = dims(o.getJSONObject("style_ttl"));
        long[] dd = dims(o.getJSONObject("style_dp"));
        s = new float[][] { flat(o.getJSONObject("style_ttl").get("data")), flat(o.getJSONObject("style_dp").get("data")) };
        styles.put(voice, s);
        styleDims.put(voice, new long[][] { dt, dd });
        return s;
    }

    private static long[] dims(JSONObject e) throws Exception {
        JSONArray a = e.getJSONArray("dims");
        long[] d = new long[a.length()];
        for (int i = 0; i < d.length; i++) d[i] = a.getLong(i);
        return d;
    }

    private static float[] flat(Object data) throws Exception {
        ArrayList<Float> out = new ArrayList<>();
        walk(data, out);
        float[] f = new float[out.size()];
        for (int i = 0; i < f.length; i++) f[i] = out.get(i);
        return f;
    }

    private static void walk(Object o, List<Float> out) throws Exception {
        if (o instanceof JSONArray) {
            JSONArray a = (JSONArray) o;
            for (int i = 0; i < a.length(); i++) walk(a.get(i), out);
        } else out.add(((Number) o).floatValue());
    }

    // ------------------------------------------------------------------ chữ -> mã ký tự (text_processor.py)
    private static final Pattern EMOJI = Pattern.compile("[\\x{1F000}-\\x{1FAFF}\\x{2600}-\\x{27BF}]+");
    private static final String[][] REPL = {
        { "–", "-" }, { "‑", "-" }, { "—", "-" }, { "_", " " }, { "“", "\"" }, { "”", "\"" }, { "‘", "'" }, { "’", "'" }, { "´", "'" },
        { "`", "'" }, { "[", " " }, { "]", " " }, { "|", " " }, { "/", " " }, { "#", " " }, { "→", " " }, { "←", " " }, { "@", " at " },
    };
    private static final Pattern TRAIL = Pattern.compile("[.!?;:,'\")\\]}…。」』】〉》›»]$");

    static String normalize(String text) {
        String t = Normalizer.normalize(text, Normalizer.Form.NFKD);
        t = EMOJI.matcher(t).replaceAll("");
        for (String[] r : REPL) t = t.replace(r[0], r[1]);
        t = t.replaceAll("[♥☆♡©\\\\]", "");
        t = t.replaceAll(" ([,.!?;:'])", "$1");
        while (t.contains("\"\"")) t = t.replace("\"\"", "\"");
        while (t.contains("''")) t = t.replace("''", "'");
        t = t.replaceAll("\\s+", " ").trim();
        if (!t.isEmpty() && !TRAIL.matcher(t).find()) t += ".";
        return "<vi>" + t + "</vi>";
    }

    private long[] ids(String text) {
        String t = normalize(text);
        long[] buf = new long[t.length()];
        int n = 0;
        for (int i = 0; i < t.length(); ) {
            int cp = t.codePointAt(i);
            i += Character.charCount(cp);
            if (cp < indexer.length && indexer[cp] >= 0) buf[n++] = indexer[cp];
        }
        long[] out = new long[n];
        System.arraycopy(buf, 0, out, 0, n);
        return out;
    }

    /** Câu dài quá 300 ký tự: chia theo dấu câu / khoảng trắng (model không quen câu quá dài). */
    static List<String> pieces(String text) {
        ArrayList<String> out = new ArrayList<>();
        String rest = text.trim();
        while (rest.length() > 300) {
            int cut = -1;
            for (int i = 300; i > 120; i--) {
                char ch = rest.charAt(i);
                if (".!?;:,…。，、".indexOf(ch) >= 0) {
                    cut = i + 1;
                    break;
                }
            }
            if (cut < 0) cut = rest.lastIndexOf(' ', 300);
            if (cut <= 0) cut = 300;
            out.add(rest.substring(0, cut).trim());
            rest = rest.substring(cut).trim();
        }
        if (!rest.isEmpty()) out.add(rest);
        return out;
    }

    // ------------------------------------------------------------------ tổng hợp
    /** Sóng âm float (-1..1, mono, sampleRate Hz) của một câu. speed: 1 = tốc độ gốc (đã nhân 1,05 như korvatts). */
    synchronized float[] synth(String text, String voice, float speed, int steps) throws Exception {
        ArrayList<float[]> parts = new ArrayList<>();
        int total = 0;
        int gap = (int) (0.12f * sampleRate);
        for (String p : pieces(text)) {
            float[] w = synthOne(p, voice, speed, steps);
            if (w.length == 0) continue;
            if (!parts.isEmpty()) {
                parts.add(new float[gap]);
                total += gap;
            }
            parts.add(w);
            total += w.length;
        }
        float[] out = new float[total];
        int o = 0;
        for (float[] w : parts) {
            System.arraycopy(w, 0, out, o, w.length);
            o += w.length;
        }
        return out;
    }

    private float[] synthOne(String text, String voice, float speed, int steps) throws Exception {
        long[] ids = ids(text);
        if (ids.length < 3) return new float[0];
        float[][] st = style(voice);
        long[][] sd = styleDims.get(voice);
        int n = ids.length;
        float[] tmask = new float[n];
        java.util.Arrays.fill(tmask, 1f);
        try (
            OnnxTensor tIds = OnnxTensor.createTensor(env, LongBuffer.wrap(ids), new long[] { 1, n });
            OnnxTensor tMask = OnnxTensor.createTensor(env, FloatBuffer.wrap(tmask), new long[] { 1, 1, n });
            OnnxTensor tTtl = OnnxTensor.createTensor(env, FloatBuffer.wrap(st[0]), sd[0]);
            OnnxTensor tDp = OnnxTensor.createTensor(env, FloatBuffer.wrap(st[1]), sd[1])
        ) {
            float dur;
            Map<String, OnnxTensor> in = new HashMap<>();
            in.put("text_ids", tIds);
            in.put("style_dp", tDp);
            in.put("text_mask", tMask);
            try (OrtSession.Result r = sessions.get("duration_predictor").run(in)) {
                dur = ((float[]) r.get(0).getValue())[0] / (1.05f * Math.max(0.5f, speed));
            }
            in.clear();
            in.put("text_ids", tIds);
            in.put("style_ttl", tTtl);
            in.put("text_mask", tMask);
            try (OrtSession.Result er = sessions.get("text_encoder").run(in)) {
                OnnxTensor emb = (OnnxTensor) er.get(0);
                int wavLen = (int) (dur * sampleRate);
                int L = Math.max(1, (wavLen + chunk - 1) / chunk);
                float[] lat = new float[latentDim * L];
                for (int i = 0; i < lat.length; i++) lat[i] = (float) rnd.nextGaussian();
                float[] lmask = new float[L];
                java.util.Arrays.fill(lmask, 1f);
                long[] latShape = { 1, latentDim, L };
                try (
                    OnnxTensor tLm = OnnxTensor.createTensor(env, FloatBuffer.wrap(lmask), new long[] { 1, 1, L });
                    OnnxTensor tTotal = OnnxTensor.createTensor(env, FloatBuffer.wrap(new float[] { steps }), new long[] { 1 })
                ) {
                    for (int s = 0; s < steps; s++) {
                        try (
                            OnnxTensor tLat = OnnxTensor.createTensor(env, FloatBuffer.wrap(lat), latShape);
                            OnnxTensor tStep = OnnxTensor.createTensor(env, FloatBuffer.wrap(new float[] { s }), new long[] { 1 })
                        ) {
                            in.clear();
                            in.put("noisy_latent", tLat);
                            in.put("text_emb", emb);
                            in.put("style_ttl", tTtl);
                            in.put("text_mask", tMask);
                            in.put("latent_mask", tLm);
                            in.put("current_step", tStep);
                            in.put("total_step", tTotal);
                            try (OrtSession.Result vr = sessions.get("vector_estimator").run(in)) {
                                FloatBuffer fb = ((OnnxTensor) vr.get(0)).getFloatBuffer();
                                fb.get(lat, 0, Math.min(lat.length, fb.remaining()));
                            }
                        }
                    }
                    try (OnnxTensor tLat = OnnxTensor.createTensor(env, FloatBuffer.wrap(lat), latShape)) {
                        in.clear();
                        in.put("latent", tLat);
                        try (OrtSession.Result wr = sessions.get("vocoder").run(in)) {
                            FloatBuffer fb = ((OnnxTensor) wr.get(0)).getFloatBuffer();
                            int len = Math.min(fb.remaining(), Math.max(0, wavLen));
                            float[] wav = new float[len];
                            fb.get(wav, 0, len);
                            fadeTail(wav);
                            return wav;
                        }
                    }
                }
            }
        }
    }

    /** Làm nhỏ dần 30 ms cuối (tránh tiếng tách khi cắt đúng độ dài dự đoán; audio_post.py). */
    private void fadeTail(float[] w) {
        int n = Math.min(w.length, (int) (0.03f * sampleRate));
        for (int i = 0; i < n; i++) w[w.length - 1 - i] *= (float) i / n;
    }

    static void log(String m, Throwable e) {
        Log.w(TAG, m, e);
    }
}
