package com.fws.globalbook;

import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Biên tập HachimiMT bằng ONNX Runtime gốc (`MtCore`). Model (encoder/decoder.onnx) do JS chép sang một lần từ IndexedDB
 * (bản đã giải mã) vào thư mục riêng của app `files/mt` (giống model giọng đọc ở `files/korva`), kèm dấu phiên bản `ver`.
 * Dịch chạy trên một luồng riêng; model được giải phóng sau 3 phút không dùng (đỡ ~200 MB RAM).
 */
@CapacitorPlugin(name = "Hachimi")
public class HachimiPlugin extends Plugin {
    private static final String TAG = "GbMt";
    private static final long IDLE_MS = 3 * 60 * 1000L;
    /**
     * 1 luồng: đo trên Redmi Note 13 Pro+ (Dimensity 7200 Ultra, 2 nhân A715 + 6 nhân A510), 80 câu lô 8:
     * 1 luồng 1,6–1,7 s / CPU 2,3 s; 2 luồng 2,2–2,7 s / CPU 4,4–5,4 s; 3 luồng 2,1–2,3 s / 4,8–6 s; 4 luồng 2,3–2,5 s / 6–6,8 s.
     * Decoder chạy từng bước rất nhỏ nên chia luồng chỉ thêm thời gian chờ đồng bộ: 1 luồng vừa nhanh nhất vừa tốn ít pin nhất.
     */
    private static final int THREADS = 1;
    private final ExecutorService exec = Executors.newSingleThreadExecutor((r) -> new Thread(r, "gb-mt"));
    private final Handler main = new Handler(Looper.getMainLooper());
    private MtCore core;
    private int coreThreads;
    private final Runnable idle = () -> exec.execute(this::releaseNow);

    private File dir() {
        File d = new File(getContext().getFilesDir(), "mt");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private static boolean okName(String n) {
        return "encoder.onnx".equals(n) || "decoder.onnx".equals(n);
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        File v = new File(dir(), "ver");
        String ver = "";
        try {
            if (v.exists() && new File(dir(), "encoder.onnx").exists() && new File(dir(), "decoder.onnx").exists()) {
                ver = new String(java.nio.file.Files.readAllBytes(v.toPath()), StandardCharsets.UTF_8).trim();
            }
        } catch (Exception ignored) {
        }
        r.put("ver", ver);
        r.put("threads", THREADS);
        call.resolve(r);
    }

    /** Ghi một phần file model (base64), `append` = nối vào phần trước. */
    @PluginMethod
    public void put(PluginCall call) {
        String name = call.getString("name", "");
        String b64 = call.getString("b64", "");
        boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
        if (!okName(name)) {
            call.reject("bad name");
            return;
        }
        exec.execute(() -> {
            try {
                releaseNow();
                File part = new File(dir(), name + ".part");
                try (FileOutputStream o = new FileOutputStream(part, append)) {
                    o.write(Base64.decode(b64, Base64.DEFAULT));
                }
                call.resolve();
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    /** Chép xong: đổi các file tạm thành file thật và ghi dấu phiên bản. */
    @PluginMethod
    public void commit(PluginCall call) {
        String ver = call.getString("ver", "");
        exec.execute(() -> {
            try {
                releaseNow();
                for (String n : new String[] {"encoder.onnx", "decoder.onnx"}) {
                    File part = new File(dir(), n + ".part");
                    File dst = new File(dir(), n);
                    if (!part.exists()) throw new IllegalStateException("missing " + n);
                    if (dst.exists() && !dst.delete()) throw new IllegalStateException("delete " + n);
                    if (!part.renameTo(dst)) throw new IllegalStateException("rename " + n);
                }
                try (FileOutputStream o = new FileOutputStream(new File(dir(), "ver"))) {
                    o.write(ver.getBytes(StandardCharsets.UTF_8));
                }
                call.resolve();
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    /**
     * Dịch các câu đã mã hoá (`ids`: mảng các mảng id). Câu dài gần nhau chạy chung lô `batch` (ít phần đệm), trả về đúng thứ tự.
     * Báo tiến độ bằng sự kiện `progress` {id, p}.
     */
    @PluginMethod
    public void translate(PluginCall call) {
        exec.execute(() -> {
            main.removeCallbacks(idle);
            try {
                JSONArray arr = call.getData().getJSONArray("ids");
                int pad = call.getInt("pad", 0), eos = call.getInt("eos", 0), heads = call.getInt("heads", 8), dim = call.getInt("dim", 64);
                int layers = call.getInt("layers", 6), maxOut = call.getInt("maxOut", 256), batch = Math.max(1, call.getInt("batch", 8));
                int id = call.getInt("id", 0);
                // số luồng: mặc định THREADS; `threads` chỉ dùng khi đo thử (DevTools)
                int th = Math.max(1, Math.min(8, call.getInt("threads", THREADS)));
                if (core != null && coreThreads != th) releaseNow();
                int n = arr.length();
                long[][] ids = new long[n][];
                for (int i = 0; i < n; i++) {
                    JSONArray row = arr.getJSONArray(i);
                    ids[i] = new long[row.length()];
                    for (int k = 0; k < row.length(); k++) ids[i][k] = row.getLong(k);
                }
                if (core == null) {
                    long t0 = System.currentTimeMillis();
                    core = new MtCore(new File(dir(), "encoder.onnx").getPath(), new File(dir(), "decoder.onnx").getPath(), th);
                    coreThreads = th;
                    Log.i(TAG, "load " + (System.currentTimeMillis() - t0) + "ms threads=" + th);
                }
                Integer[] order = new Integer[n];
                for (int i = 0; i < n; i++) order[i] = i;
                final long[][] src = ids;
                Arrays.sort(order, (a, b) -> Integer.compare(src[a].length, src[b].length));
                long[][] res = new long[n][];
                long t0 = System.currentTimeMillis();
                long cpu0 = cpuMs();
                for (int i = 0; i < n; i += batch) {
                    int m = Math.min(batch, n - i);
                    long[][] b = new long[m][];
                    for (int k = 0; k < m; k++) b[k] = ids[order[i + k]];
                    long[][] o = core.translate(b, pad, eos, heads, dim, layers, maxOut);
                    for (int k = 0; k < m; k++) res[order[i + k]] = o[k];
                    JSObject p = new JSObject();
                    p.put("id", id);
                    p.put("p", (double) (i + m) / n);
                    notifyListeners("progress", p);
                }
                // cpu = thời gian CPU của cả app trong lượt dịch (cộng mọi nhân): gần đúng lượng pin tiêu
                Log.i(TAG, "translate " + n + " segs " + (System.currentTimeMillis() - t0) + "ms cpu=" + (cpuMs() - cpu0) + "ms threads=" + coreThreads);
                JSArray out = new JSArray();
                for (long[] o : res) {
                    JSONArray row = new JSONArray();
                    for (long v : o) row.put(v);
                    out.put(row);
                }
                JSObject r = new JSObject();
                r.put("out", out);
                call.resolve(r);
            } catch (Throwable e) {
                Log.w(TAG, "translate failed", e);
                releaseNow();
                call.reject(String.valueOf(e.getMessage()));
            } finally {
                main.postDelayed(idle, IDLE_MS);
            }
        });
    }

    @PluginMethod
    public void release(PluginCall call) {
        exec.execute(() -> {
            releaseNow();
            call.resolve();
        });
    }

    /** thời gian CPU (user + system) của tiến trình app, ms */
    private static long cpuMs() {
        try {
            String s = new String(java.nio.file.Files.readAllBytes(new File("/proc/self/stat").toPath()), StandardCharsets.US_ASCII);
            String[] f = s.substring(s.lastIndexOf(')') + 2).split(" ");
            long ticks = Long.parseLong(f[11]) + Long.parseLong(f[12]); // utime, stime (trường 14, 15)
            return ticks * 10; // USER_HZ = 100
        } catch (Exception e) {
            return 0;
        }
    }

    private void releaseNow() {
        if (core != null) {
            core.close();
            core = null;
            Log.i(TAG, "released");
        }
    }
}
