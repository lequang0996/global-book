package com.fws.globalbook;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ReaderAudioPlugin.class);
        registerPlugin(WebPagePlugin.class);
        registerPlugin(GuardPlugin.class);
        registerPlugin(EnginePlugin.class);
        registerPlugin(HachimiPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // mọi thiết bị luôn màn hình dọc (chủ app chọn; cùng android:screenOrientation trong manifest).
        // Lưu ý: Android 16+ trên màn hình lớn (sw ≥ 600dp) bỏ qua khoá xoay với app target SDK ≥ 36, không có cách tắt ở SDK 37
        setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        try {
            android.os.Bundle md = getPackageManager()
                .getApplicationInfo(getPackageName(), android.content.pm.PackageManager.GET_META_DATA).metaData;
            if (md != null && "true".equals(String.valueOf(md.get("gb.webDebug")))) android.webkit.WebView.setWebContentsDebuggingEnabled(true);
        } catch (Exception ignored) {
        }
    }
}
