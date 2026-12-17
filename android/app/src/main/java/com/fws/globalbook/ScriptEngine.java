package com.fws.globalbook;

import android.content.Context;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.whl.quickjs.android.QuickJSLoader;
import com.whl.quickjs.wrapper.JSCallFunction;
import com.whl.quickjs.wrapper.QuickJSContext;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.Charset;
import java.nio.charset.CharsetEncoder;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * Bộ chạy script của app, giống vBook: script lấy dữ liệu của từng trang truyện (assets/engine.js, dựng từ src/core/web/ bằng
 * scripts/build-engine.mjs) chạy trong QuickJS của code Android, không qua WebView của giao diện. Mạng (HttpURLConnection),
 * chờ (Thread.sleep), WebView (trang có lớp kiểm tra, {@link WebPagePlugin#loadFor}) và mã hoá GBK là hàm của code Android,
 * chạy đồng bộ trên luồng của bộ chạy. Nhờ vậy tải chương / kiểm tra chương mới vẫn chạy khi app ở nền và tắt màn hình
 * (WebView của giao diện bị Chromium kìm hẳn hẹn giờ và mạng khi app ra nền).
 *
 * Mỗi đối tượng gắn với luồng tạo ra nó: mọi lời gọi {@link #run} phải ở cùng luồng đó (QuickJS chạy một luồng).
 */
public final class ScriptEngine {

    private static final String TAG = "GbEngine";
    static final String UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    /** cookie dùng chung cho mọi bộ chạy (như CapacitorHttp giữ cookie của trang giữa các lần gọi) */
    private static final CookieManager COOKIES = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
    private static final Object LOAD = new Object();
    private static boolean nativeLoaded = false;
    private static String source;

    /** chữ trên trang xác minh (WebView hiện lên cho người dùng tự xác minh): JS đặt theo ngôn ngữ giao diện */
    static volatile String verifyHint = "Please verify you are human, then the page closes by itself.";
    static volatile String closeLabel = "Close";

    private final Context app;
    private final Thread owner;
    private QuickJSContext ctx;
    private int seq = 0;
    private final HashMap<Integer, String> results = new HashMap<>();
    /** đặt true để dừng sớm việc đang chạy (chờ giữa các lần gọi trả về ngay) */
    volatile boolean stop = false;
    private int runs = 0;

    public ScriptEngine(Context c) {
        app = c.getApplicationContext();
        owner = Thread.currentThread();
        synchronized (LOAD) {
            if (!nativeLoaded) {
                QuickJSLoader.init();
                nativeLoaded = true;
            }
            if (source == null) source = readAsset(app, "engine.js");
        }
        open();
    }

    private void open() {
        ctx = QuickJSContext.create();
        com.whl.quickjs.wrapper.JSObject host = ctx.createNewJSObject();
        host.setProperty("http", (JSCallFunction) args -> http(str(args, 0)));
        host.setProperty("sleep", (JSCallFunction) args -> {
            sleep(num(args, 0));
            return null;
        });
        host.setProperty("page", (JSCallFunction) args -> page(str(args, 0)));
        host.setProperty("gbk", (JSCallFunction) args -> gbk(str(args, 0)));
        host.setProperty("log", (JSCallFunction) args -> {
            Log.d(TAG, str(args, 0));
            return null;
        });
        host.setProperty("done", (JSCallFunction) args -> {
            results.put((int) num(args, 0), str(args, 1));
            return null;
        });
        ctx.getGlobalObject().setProperty("__host", host);
        host.release();
        ctx.evaluate(source, "engine.js");
    }

    /**
     * Gọi một hàm của adapter. req: { method, url, args, interactive, group }. Trả về JSON { ok, value } hoặc { ok: false, error }.
     * Chạy đồng bộ (mạng / chờ / WebView chặn luồng hiện tại).
     */
    public String run(String req) {
        if (Thread.currentThread() != owner) throw new IllegalStateException("ScriptEngine used from another thread");
        stop = false;
        int id = ++seq;
        try {
            ctx.evaluate("GB.run(" + id + "," + JSONObject.quote(req) + ")", "call.js");
        } catch (Throwable e) {
            Log.w(TAG, "run failed", e);
            results.remove(id);
            restart();
            return err(String.valueOf(e.getMessage()));
        }
        String r = results.remove(id);
        // dọn rác định kỳ (tài liệu HTML đã đọc)
        if (++runs % 20 == 0) {
            try {
                ctx.runGC();
            } catch (Throwable ignored) {
            }
        }
        return r != null ? r : err("NO_RESULT");
    }

    /** Lỗi trong QuickJS (hết bộ nhớ, ngăn xếp…): dựng lại bộ chạy cho lần gọi sau. */
    private void restart() {
        try {
            ctx.destroy();
        } catch (Throwable ignored) {
        }
        try {
            open();
        } catch (Throwable e) {
            Log.e(TAG, "engine reopen failed", e);
        }
    }

    public void close() {
        try {
            ctx.destroy();
        } catch (Throwable ignored) {
        }
    }

    static String err(String msg) {
        try {
            return new JSONObject().put("ok", false).put("error", msg == null ? "ERROR" : msg).toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"ERROR\"}";
        }
    }

    private static String str(Object[] a, int i) {
        return a != null && a.length > i && a[i] != null ? String.valueOf(a[i]) : "";
    }

    private static long num(Object[] a, int i) {
        if (a == null || a.length <= i || a[i] == null) return 0;
        Object v = a[i];
        if (v instanceof Number) return ((Number) v).longValue();
        try {
            return (long) Double.parseDouble(String.valueOf(v));
        } catch (Exception e) {
            return 0;
        }
    }

    static String readAsset(Context c, String name) {
        try (InputStream in = c.getAssets().open(name)) {
            return new String(readAll(in), "UTF-8");
        } catch (Exception e) {
            throw new RuntimeException("missing asset " + name, e);
        }
    }

    static byte[] readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toByteArray();
    }

    // ------------------------------------------------------------------ chờ
    private void sleep(long ms) {
        long end = System.currentTimeMillis() + Math.max(0, ms);
        while (!stop) {
            long left = end - System.currentTimeMillis();
            if (left <= 0) return;
            try {
                Thread.sleep(Math.min(left, 250));
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    // ------------------------------------------------------------------ mạng
    private static final Pattern META_CS = Pattern.compile("<meta[^>]+charset=[\"']?\\s*([\\w-]+)", Pattern.CASE_INSENSITIVE);

    /** Như httpRequest của src/core/http.ts (CapacitorHttp): tự đi theo chuyển hướng (tối đa 5, nâng http lên https), không ném lỗi theo mã HTTP. */
    static String http(String reqJson) {
        try {
            JSONObject o = new JSONObject(reqJson);
            String url = o.getString("url");
            String method = o.optString("method", "GET");
            JSONObject headers = o.optJSONObject("headers");
            String body = o.has("body") && !o.isNull("body") ? o.optString("body") : null;
            int timeout = o.optInt("timeoutMs", 30000);
            String charset = o.optString("charset", "");
            for (int hop = 0; hop < 6; hop++) {
                URI uri = URI.create(url);
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(timeout);
                c.setReadTimeout(timeout);
                c.setRequestMethod(method);
                boolean hasUA = false;
                if (headers != null) {
                    Iterator<String> ks = headers.keys();
                    while (ks.hasNext()) {
                        String k = ks.next();
                        if (k.equalsIgnoreCase("user-agent")) hasUA = true;
                        c.setRequestProperty(k, headers.optString(k));
                    }
                }
                if (!hasUA) c.setRequestProperty("User-Agent", UA);
                Map<String, List<String>> ck = COOKIES.get(uri, new HashMap<>());
                List<String> cookie = ck.get("Cookie");
                if (cookie != null && !cookie.isEmpty()) c.setRequestProperty("Cookie", String.join("; ", cookie));
                if (body != null && "POST".equalsIgnoreCase(method)) {
                    c.setDoOutput(true);
                    try (OutputStream os = c.getOutputStream()) {
                        os.write(body.getBytes("UTF-8"));
                    }
                }
                int code = c.getResponseCode();
                try {
                    COOKIES.put(uri, c.getHeaderFields());
                } catch (Exception ignored) {
                }
                String loc = c.getHeaderField("Location");
                if (code >= 300 && code < 400 && loc != null && hop < 5) {
                    url = uri.resolve(loc).toString().replaceFirst("(?i)^http:", "https:");
                    boolean keep = code == 307 || code == 308;
                    if (!keep) {
                        method = "GET";
                        body = null;
                    }
                    c.disconnect();
                    continue;
                }
                InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                byte[] bytes = in == null ? new byte[0] : readAll(in);
                if (in != null) in.close();
                String text = decode(bytes, charset, c.getContentType());
                JSONObject h = new JSONObject();
                for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                    if (e.getKey() == null) continue;
                    h.put(e.getKey().toLowerCase(), String.join(", ", e.getValue()));
                }
                c.disconnect();
                return new JSONObject().put("status", code).put("headers", h).put("body", text).put("url", url).toString();
            }
            return err("TOO_MANY_REDIRECTS").replace("\"ok\":false,", "");
        } catch (Exception e) {
            try {
                return new JSONObject().put("error", String.valueOf(e.getMessage())).toString();
            } catch (Exception x) {
                return "{\"error\":\"NETWORK\"}";
            }
        }
    }

    private static String decode(byte[] b, String charset, String contentType) {
        String cs = charset;
        if ("auto".equalsIgnoreCase(cs)) {
            String head = new String(b, 0, Math.min(b.length, 2048), Charset.forName("ISO-8859-1"));
            Matcher m = META_CS.matcher(head);
            cs = m.find() ? m.group(1) : "UTF-8";
        } else if (cs == null || cs.isEmpty()) {
            cs = "UTF-8";
            if (contentType != null) {
                Matcher m = Pattern.compile("charset=([\\w-]+)", Pattern.CASE_INSENSITIVE).matcher(contentType);
                if (m.find()) cs = m.group(1);
            }
        }
        if (cs.equalsIgnoreCase("gb2312") || cs.equalsIgnoreCase("gbk")) cs = "GBK";
        try {
            return new String(b, Charset.forName(cs));
        } catch (Exception e) {
            return new String(b, Charset.forName("UTF-8"));
        }
    }

    // ------------------------------------------------------------------ GBK
    /** Như gbkEncode của src/core/web/gbk.ts: chữ ASCII như encodeURIComponent, chữ Hán theo GBK, ký tự không có trong GBK bị bỏ. */
    static String gbk(String s) {
        StringBuilder out = new StringBuilder();
        CharsetEncoder enc = Charset.forName("GBK").newEncoder();
        int i = 0;
        while (i < s.length()) {
            int cp = s.codePointAt(i);
            String ch = new String(Character.toChars(cp));
            i += Character.charCount(cp);
            if (cp < 0x80) {
                if ((cp >= 'A' && cp <= 'Z') || (cp >= 'a' && cp <= 'z') || (cp >= '0' && cp <= '9') || "-_.!~*'()".indexOf(cp) >= 0) out.append((char) cp);
                else out.append(String.format("%%%02X", cp));
                continue;
            }
            if (!enc.canEncode(ch)) continue;
            try {
                ByteBuffer bb = enc.encode(CharBuffer.wrap(ch));
                while (bb.hasRemaining()) out.append(String.format("%%%02X", bb.get() & 0xff));
            } catch (Exception ignored) {
            }
        }
        return out.toString();
    }

    // ------------------------------------------------------------------ WebView
    private static final long PAUSE_MS = 10 * 60_000L;
    /** tên miền -> thời điểm được chạy việc nền lại (vừa gặp trang xác minh khi chạy nền, hoặc người dùng bấm Đóng) */
    private static final java.util.concurrent.ConcurrentHashMap<String, Long> paused = new java.util.concurrent.ConcurrentHashMap<>();

    /** Trang có lớp kiểm tra: mở bằng WebView thật (WebPagePlugin), chờ kết quả. Không có giao diện thì báo NO_UI. */
    private String page(String reqJson) {
        try {
            JSObject o = JSObject.fromJSONObject(new JSONObject(reqJson));
            boolean interactive = o.getBoolean("interactive", false);
            String host = "";
            try {
                host = URI.create(o.getString("url", "")).getHost();
            } catch (Exception ignored) {
            }
            if (host == null) host = "";
            Long until = paused.get(host);
            if (!interactive && until != null && until > System.currentTimeMillis()) return "{\"challenge\":true}";
            o.put("background", !interactive);
            o.put("hint", verifyHint);
            o.put("close", closeLabel);
            final String[] out = {null};
            final CountDownLatch done = new CountDownLatch(1);
            WebPagePlugin.loadFor(o, new WebPagePlugin.Reply() {
                @Override
                public void ok(JSObject ret) {
                    out[0] = ret.toString();
                    done.countDown();
                }

                @Override
                public void err(String msg) {
                    try {
                        out[0] = new JSONObject().put("error", msg).toString();
                    } catch (Exception e) {
                        out[0] = "{\"error\":\"PAGE\"}";
                    }
                    done.countDown();
                }
            });
            // trang hiện lên cho người dùng xác minh có thể mất vài phút; việc nền thì WebPagePlugin tự dừng sớm
            // (gồm cả thời gian xếp hàng sau các trang khác)
            if (!done.await(interactive ? 600 : 300, TimeUnit.SECONDS)) return "{\"error\":\"TIMEOUT\"}";
            try {
                JSONObject r = new JSONObject(out[0]);
                if (r.optBoolean("challenge") || r.optBoolean("closed")) paused.put(host, System.currentTimeMillis() + PAUSE_MS);
                else if (r.optBoolean("shown")) paused.remove(host);
            } catch (Exception ignored) {
            }
            return out[0];
        } catch (Exception e) {
            return "{\"error\":\"PAGE\"}";
        }
    }
}
