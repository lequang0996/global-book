package com.fws.globalbook;

import android.content.Context;
import android.util.Log;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Tải model giọng AI (KorvaTTS) về files/korva/ bằng code Android (file lớn, không đi qua WebView): korva.zip trong gói tài nguyên
 * mã hoá trên GitHub (nguồn chính, { parts, bases }), hoặc từng file rời (Hugging Face) / korva.zip trên Drive (dự phòng). Chỉ lưu model, không lưu file âm thanh nào.
 */
final class VoiceStore {

    private static final String TAG = "GbVoice";

    interface Progress {
        void on(JSObject p);
    }

    private static volatile boolean busy = false;

    static boolean busy() {
        return busy;
    }

    /** files: [{ url, path, size }] (path: đường dẫn trong files/korva, hoặc "*.zip" để giải nén vào đó). */
    static void install(Context c, JSONArray files, Progress cb) {
        if (busy) return;
        busy = true;
        new Thread(() -> {
            File root = VoiceFiles.dir(c);
            try {
                long total = 0;
                for (int i = 0; i < files.length(); i++) total += files.getJSONObject(i).optLong("size", 0);
                long[] got = { 0 };
                for (int i = 0; i < files.length(); i++) {
                    JSONObject f = files.getJSONObject(i);
                    String path = f.getString("path");
                    if (path.contains("..")) throw new IllegalArgumentException("bad path");
                    File dest = new File(root, path);
                    if (!path.endsWith(".zip") && dest.isFile() && f.optLong("size", -1) == dest.length()) {
                        got[0] += dest.length();
                        continue; // đã có (tải dở lần trước)
                    }
                    dest.getParentFile().mkdirs();
                    File part = new File(dest.getPath() + ".part");
                    final long totalF = total;
                    JSONArray packParts = f.optJSONArray("parts");
                    if (packParts != null) {
                        // gói tài nguyên GitHub (src/core/pack.ts): tải từng phần đã mã hoá, giải mã, ghép vào file
                        fetchPack(packParts, f.getJSONArray("bases"), part, got[0], totalF, cb);
                        if (part.length() != f.optLong("size", -1)) throw new java.io.IOException("PACK_SIZE");
                        got[0] += part.length();
                        unzip(part, root);
                        part.delete();
                        continue;
                    }
                    // url chính rồi các url dự phòng (alt): kho cache của CI -> Drive
                    java.util.List<String> urls = new java.util.ArrayList<>();
                    urls.add(f.getString("url"));
                    JSONArray alt = f.optJSONArray("alt");
                    if (alt != null) for (int k = 0; k < alt.length(); k++) urls.add(alt.getString(k));
                    Exception last = null;
                    boolean ok = false;
                    for (String u : urls) {
                        try {
                            fetch(u, part, n -> {
                                JSObject p = new JSObject();
                                p.put("got", got[0] + n);
                                p.put("total", totalF);
                                cb.on(p);
                            });
                            long want = f.optLong("size", 0);
                            if (want > 0 && part.length() != want) throw new java.io.IOException("size " + part.length() + " != " + want);
                            ok = true;
                            break;
                        } catch (Exception e) {
                            last = e;
                            Log.w(TAG, "download failed, trying next source", e);
                        }
                    }
                    if (!ok) throw last != null ? last : new java.io.IOException("download");
                    got[0] += part.length();
                    if (path.endsWith(".zip")) {
                        unzip(part, root);
                        part.delete();
                    } else if (!part.renameTo(dest)) throw new java.io.IOException("rename");
                }
                VoiceModule.releaseModel(c);
                JSObject p = new JSObject();
                p.put("done", true);
                p.put("installed", VoiceFiles.installed(c));
                cb.on(p);
            } catch (Exception e) {
                Log.w(TAG, "install failed", e);
                JSObject p = new JSObject();
                p.put("error", String.valueOf(e.getMessage()));
                cb.on(p);
            } finally {
                busy = false;
            }
        }, "gb-voice-dl").start();
    }

    interface Bytes {
        void on(long n);
    }

    private static void fetch(String url, File out, Bytes cb) throws Exception {
        String u = url;
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(30000);
            c.setReadTimeout(120000);
            c.setRequestProperty("User-Agent", ScriptEngine.UA);
            int code = c.getResponseCode();
            String loc = c.getHeaderField("Location");
            if (code >= 300 && code < 400 && loc != null) {
                u = new URL(new URL(u), loc).toString();
                c.disconnect();
                continue;
            }
            if (code != 200) throw new java.io.IOException("HTTP " + code);
            try (InputStream in = c.getInputStream(); FileOutputStream o = new FileOutputStream(out)) {
                byte[] buf = new byte[65536];
                long n = 0, last = 0;
                int r;
                while ((r = in.read(buf)) > 0) {
                    o.write(buf, 0, r);
                    n += r;
                    if (n - last > 512 * 1024) {
                        last = n;
                        cb.on(n);
                    }
                }
                cb.on(n);
            } finally {
                c.disconnect();
            }
            return;
        }
        throw new java.io.IOException("TOO_MANY_REDIRECTS");
    }

    /** Các phần của một file trong gói GitHub -> file `out` (đã giải mã). bases: các địa chỉ gốc (GitHub, jsDelivr). */
    private static void fetchPack(JSONArray parts, JSONArray bases, File out, long gotBefore, long total, Progress cb) throws Exception {
        File tmp = new File(out.getPath() + ".enc");
        long done = 0;
        int base = 0;
        try (FileOutputStream o = new FileOutputStream(out)) {
            for (int i = 0; i < parts.length(); i++) {
                JSONObject pt = parts.getJSONObject(i);
                String name = pt.getString("p");
                long n = pt.getLong("n");
                if (!name.matches("[0-9a-f]{32}\\.bin")) throw new IllegalArgumentException("bad part");
                Exception last = null;
                boolean ok = false;
                for (int k = 0; k < bases.length() * 2 && !ok; k++) {
                    int b = (base + k) % bases.length();
                    try {
                        final long d0 = done;
                        fetch(bases.getString(b) + name, tmp, x -> {
                            JSObject p = new JSObject();
                            p.put("got", gotBefore + d0 + x);
                            p.put("total", total);
                            cb.on(p);
                        });
                        if (tmp.length() != n) throw new java.io.IOException("size " + tmp.length() + " != " + n);
                        base = b; // nguồn này chạy được: các phần sau dùng luôn
                        ok = true;
                    } catch (Exception e) {
                        last = e;
                        Log.w(TAG, "pack part failed, trying next source", e);
                    }
                }
                if (!ok) throw last != null ? last : new java.io.IOException("download");
                byte[] enc = new byte[(int) n];
                try (java.io.DataInputStream in = new java.io.DataInputStream(new java.io.FileInputStream(tmp))) {
                    in.readFully(enc);
                }
                o.write(Pack.open(enc, enc.length));
                done += n;
            }
        } finally {
            tmp.delete();
        }
    }

    private static void unzip(File zip, File root) throws Exception {
        String base = root.getCanonicalPath() + File.separator;
        try (ZipInputStream z = new ZipInputStream(new java.io.FileInputStream(zip))) {
            ZipEntry e;
            byte[] buf = new byte[65536];
            while ((e = z.getNextEntry()) != null) {
                File f = new File(root, e.getName());
                if (!f.getCanonicalPath().startsWith(base)) continue; // chặn đường dẫn thoát thư mục
                if (e.isDirectory()) {
                    f.mkdirs();
                    continue;
                }
                f.getParentFile().mkdirs();
                try (FileOutputStream o = new FileOutputStream(f)) {
                    int r;
                    while ((r = z.read(buf)) > 0) o.write(buf, 0, r);
                }
            }
        }
    }

    static void remove(Context c) {
        VoiceModule.releaseModel(c);
        deleteAll(VoiceFiles.dir(c));
    }

    private static void deleteAll(File f) {
        File[] l = f.listFiles();
        if (l != null) for (File x : l) deleteAll(x);
        f.delete();
    }

    static long size(Context c) {
        return sizeOf(VoiceFiles.dir(c));
    }

    private static long sizeOf(File f) {
        if (f.isFile()) return f.length();
        long n = 0;
        File[] l = f.listFiles();
        if (l != null) for (File x : l) n += sizeOf(x);
        return n;
    }
}
