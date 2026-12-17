package com.fws.globalbook;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.JSObject;
import java.util.Iterator;

/** Chữ theo ngôn ngữ giao diện cho thông báo do code Android tự hiện (tải nền, chương mới), lưu để dùng cả khi app chưa mở. */
final class Strings {

    private static final String PREFS = "gb_strings";

    static void save(Context c, JSObject s) {
        SharedPreferences.Editor e = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        Iterator<String> it = s.keys();
        while (it.hasNext()) {
            String k = it.next();
            e.putString(k, s.optString(k));
        }
        e.apply();
    }

    /** Chữ đã lưu, hoặc def (tiếng Việt) khi JS chưa đặt. "%d" / "%s" thay bằng args. */
    static String get(Context c, String key, String def, Object... args) {
        String v = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(key, def);
        if (v == null || v.isEmpty()) v = def;
        try {
            return args.length == 0 ? v : String.format(v, args);
        } catch (Exception e) {
            return v;
        }
    }
}
