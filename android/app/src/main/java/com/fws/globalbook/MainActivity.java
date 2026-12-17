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
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // điện thoại luôn màn hình dọc (máy tính bảng / màn hình lớn vẫn xoay tự do)
        if (getResources().getConfiguration().smallestScreenWidthDp < 600) {
            setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        }
        try {
            android.os.Bundle md = getPackageManager()
                .getApplicationInfo(getPackageName(), android.content.pm.PackageManager.GET_META_DATA).metaData;
            if (md != null && "true".equals(String.valueOf(md.get("gb.webDebug")))) android.webkit.WebView.setWebContentsDebuggingEnabled(true);
        } catch (Exception ignored) {
        }
    }
}
