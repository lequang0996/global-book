package com.fws.globalbook;

import android.content.Context;
import com.getcapacitor.JSArray;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Kết quả do code Android làm ra khi app có thể đang ở nền (chương đã tải, mục lục mới), chờ JS lưu vào thư viện (IndexedDB).
 * Mỗi chương một file trong files/staged/ch, mỗi lần có chương mới một file trong files/staged/toc. JS lấy ra bằng
 * {@link EnginePlugin#takeStaged}, lưu xong thì báo lại (ack) mới xoá, nên app bị tắt giữa chừng cũng không mất chương.
 */
final class Staged {

    private static File dir(Context c, String sub) {
        File d = new File(c.getFilesDir(), "staged/" + sub);
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private static String safe(String id) {
        return id.replaceAll("[^A-Za-z0-9_-]", "_");
    }

    /** Ghi file mới (ghi file tạm rồi đổi tên để JS không đọc phải file đang ghi dở). */
    private static void write(File f, String text) throws Exception {
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream o = new FileOutputStream(tmp)) {
            o.write(text.getBytes("UTF-8"));
        }
        if (!tmp.renameTo(f)) throw new java.io.IOException("rename failed");
    }

    /** url: link chương (JS tìm chương theo link, vì chỉ số chương do UpdateWorker đoán có thể lệch với thư viện). */
    static void putChapter(Context c, String storyId, int idx, String url, JSONArray lines) throws Exception {
        JSONObject o = new JSONObject().put("s", storyId).put("i", idx).put("u", url).put("l", lines);
        write(new File(dir(c, "ch"), safe(storyId) + "__" + idx + ".json"), o.toString());
    }

    static void putToc(Context c, String storyId, JSONArray items) throws Exception {
        JSONObject o = new JSONObject().put("s", storyId).put("items", items);
        write(new File(dir(c, "toc"), safe(storyId) + "__" + System.currentTimeMillis() + ".json"), o.toString());
    }

    static int count(Context c) {
        String[] n = dir(c, "ch").list((d, name) -> name.endsWith(".json"));
        return n == null ? 0 : n.length;
    }

    /** Số chương đang chờ JS nhận của một truyện. */
    static int count(Context c, String storyId) {
        String p = safe(storyId) + "__";
        String[] n = dir(c, "ch").list((d, name) -> name.startsWith(p) && name.endsWith(".json"));
        return n == null ? 0 : n.length;
    }

    static JSArray take(Context c, int max) {
        return read(dir(c, "ch"), max);
    }

    static JSArray takeToc(Context c) {
        return read(dir(c, "toc"), 1000);
    }

    private static JSArray read(File d, int max) {
        JSArray out = new JSArray();
        File[] fs = d.listFiles((x, name) -> name.endsWith(".json"));
        if (fs == null) return out;
        Arrays.sort(fs, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        for (File f : fs) {
            if (out.length() >= max) break;
            try (FileInputStream in = new FileInputStream(f)) {
                JSONObject o = new JSONObject(new String(ScriptEngine.readAll(in), "UTF-8"));
                o.put("key", d.getName() + "/" + f.getName());
                out.put(o);
            } catch (Exception e) {
                f.delete(); // file hỏng: bỏ
            }
        }
        return out;
    }

    /** JS đã lưu xong: xoá các file này. */
    static void ack(Context c, JSONArray keys) {
        if (keys == null) return;
        File root = new File(c.getFilesDir(), "staged");
        for (int k = 0; k < keys.length(); k++) {
            String key = keys.optString(k, "");
            if (key.contains("..") || key.isEmpty()) continue;
            new File(root, key).delete();
        }
    }
}
