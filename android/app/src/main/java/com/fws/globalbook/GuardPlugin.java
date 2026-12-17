package com.fws.globalbook;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;
import android.os.Debug;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.WindowManager;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Bảo vệ ví và nội dung:
 *  - seal/open: mã hoá AES-256-GCM bằng khoá trong Android Keystore (khoá không xuất ra được, kể cả khi dịch ngược app).
 *  - integrity: dấu hiệu bị can thiệp (root, hook Frida/Xposed, gỡ lỗi, app nhân bản, app bị sửa rồi ký lại bằng khoá khác
 *    so với {@code BuildConfig.CERT_SHA256}); app vẫn chạy, chỉ tạm dừng nhận kim cương thưởng.
 *  - subs: gói đăng ký đang có, chỉ tính giao dịch có chữ ký hợp lệ của Google Play ({@code BuildConfig.PLAY_LICENSE_KEY})
 *    và đúng tên gói (chống giả lập thanh toán kiểu Lucky Patcher).
 *  - setSecure: chặn chụp / quay màn hình (FLAG_SECURE) khi đang xem nội dung chương, từ điển tên của truyện.
 */
@CapacitorPlugin(name = "Guard")
public class GuardPlugin extends Plugin {

    private static final String ALIAS = "gb_wallet_key_v1";
    private static final byte[] AAD = "com.fws.globalbook.wallet.v1".getBytes(StandardCharsets.UTF_8);

    // ------------------------------------------------------------ Keystore
    private SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        java.security.Key k = ks.getKey(ALIAS, null);
        if (k instanceof SecretKey) return (SecretKey) k;
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return kg.generateKey();
    }

    @PluginMethod
    public void seal(PluginCall call) {
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key());
            c.updateAAD(AAD);
            byte[] enc = c.doFinal(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            byte[] iv = c.getIV();
            byte[] out = new byte[iv.length + enc.length];
            System.arraycopy(iv, 0, out, 0, iv.length);
            System.arraycopy(enc, 0, out, iv.length, enc.length);
            JSObject r = new JSObject();
            r.put("data", Base64.encodeToString(out, Base64.NO_WRAP));
            call.resolve(r);
        } catch (Exception e) {
            call.reject("SEAL_FAILED");
        }
    }

    @PluginMethod
    public void open(PluginCall call) {
        try {
            byte[] blob = Base64.decode(call.getString("data", ""), Base64.NO_WRAP);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, blob, 0, 12));
            c.updateAAD(AAD);
            byte[] plain = c.doFinal(blob, 12, blob.length - 12);
            JSObject r = new JSObject();
            r.put("text", new String(plain, StandardCharsets.UTF_8));
            call.resolve(r);
        } catch (Exception e) {
            call.reject("OPEN_FAILED");
        }
    }

    // ------------------------------------------------------------ chụp màn hình
    @PluginMethod
    public void setSecure(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            call.resolve();
        });
    }

    // ------------------------------------------------------------ môi trường
    private static final String[] SU_PATHS = {
        "/system/bin/su", "/system/xbin/su", "/sbin/su", "/system/sbin/su", "/vendor/bin/su", "/su/bin/su",
        "/system/app/Superuser.apk", "/data/local/xbin/su", "/data/local/bin/su", "/data/local/su",
        "/data/adb/magisk", "/data/adb/ksu", "/data/adb/ksud", "/cache/.disable_magisk", "/dev/.magisk.unblock",
    };
    private static final String[] HOOKS = { "frida", "gum-js", "xposed", "lsposed", "edxp", "riru", "zygisk", "substrate", "sandhook" };

    @PluginMethod
    public void integrity(PluginCall call) {
        new Thread(() -> {
            JSArray reasons = new JSArray();
            Context ctx = getContext();
            try {
                if ((ctx.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) reasons.put("debuggable");
                if (Debug.isDebuggerConnected() || Debug.waitingForDebugger()) reasons.put("debugger");
                if (tracer()) reasons.put("tracer");
                if (hooks()) reasons.put("hook");
                if (xposed()) reasons.put("xposed");
                if (su()) reasons.put("root");
                if (Build.TAGS != null && Build.TAGS.contains("test-keys")) reasons.put("test-keys");
                if (cloned(ctx)) reasons.put("clone");
                if (!signatureOk(ctx)) reasons.put("signature");
            } catch (Throwable ignored) {
            }
            JSObject r = new JSObject();
            r.put("ok", reasons.length() == 0);
            r.put("reasons", reasons);
            r.put("certCheck", !allowedCerts().isEmpty());
            call.resolve(r);
        }).start();
    }

    private static boolean su() {
        for (String p : SU_PATHS) if (new File(p).exists()) return true;
        String path = System.getenv("PATH");
        if (path != null) for (String d : path.split(":")) if (!d.isEmpty() && new File(d, "su").exists()) return true;
        return false;
    }

    private static boolean tracer() {
        try (BufferedReader r = new BufferedReader(new FileReader("/proc/self/status"))) {
            String l;
            while ((l = r.readLine()) != null) {
                if (l.startsWith("TracerPid:")) return !"0".equals(l.substring(10).trim());
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static boolean hooks() {
        try (BufferedReader r = new BufferedReader(new FileReader("/proc/self/maps"))) {
            String l;
            while ((l = r.readLine()) != null) {
                String low = l.toLowerCase();
                for (String h : HOOKS) if (low.contains(h)) return true;
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static boolean xposed() {
        for (String n : new String[] { "de.robv.android.xposed.XposedBridge", "de.robv.android.xposed.XC_MethodHook" }) {
            try {
                Class.forName(n, false, ClassLoader.getSystemClassLoader());
                return true;
            } catch (Throwable ignored) {
            }
        }
        for (StackTraceElement e : new Throwable().getStackTrace()) {
            String c = e.getClassName().toLowerCase();
            if (c.contains("xposed") || c.contains("lsposed")) return true;
        }
        return false;
    }

    /** App nhân bản / không gian ảo: thư mục dữ liệu không phải /data/user/<n>/<gói> hay /data/data/<gói>. */
    private static boolean cloned(Context ctx) {
        File d = ctx.getFilesDir();
        if (d == null) return false;
        String dir = d.getAbsolutePath() + "/";
        return !dir.matches("^/data/(user(_de)?/\\d+|data)/" + java.util.regex.Pattern.quote(ctx.getPackageName()) + "/.*");
    }

    private static List<String> allowedCerts() {
        List<String> out = new ArrayList<>();
        for (String s : BuildConfig.CERT_SHA256.split(",")) {
            String h = s.trim().replace(":", "").toLowerCase();
            if (h.length() == 64) out.add(h);
        }
        return out;
    }

    @SuppressWarnings("deprecation")
    private static boolean signatureOk(Context ctx) throws Exception {
        List<String> allowed = allowedCerts();
        if (allowed.isEmpty()) return true;
        PackageManager pm = ctx.getPackageManager();
        Signature[] sigs;
        if (Build.VERSION.SDK_INT >= 28) {
            SigningInfo si = pm.getPackageInfo(ctx.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES).signingInfo;
            if (si == null) return false;
            sigs = si.hasMultipleSigners() ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
        } else {
            sigs = pm.getPackageInfo(ctx.getPackageName(), PackageManager.GET_SIGNATURES).signatures;
        }
        if (sigs == null) return false;
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        for (Signature s : sigs) {
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest(s.toByteArray())) sb.append(String.format("%02x", b));
            if (allowed.contains(sb.toString())) return true;
        }
        return false;
    }

    // ------------------------------------------------------------ giao dịch có chữ ký hợp lệ
    private static PublicKey licenseKey() {
        String b64 = BuildConfig.PLAY_LICENSE_KEY.trim();
        if (b64.isEmpty()) return null;
        try {
            return KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(Base64.decode(b64, Base64.DEFAULT)));
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean validPurchase(Purchase p, String pkg, PublicKey k) {
        if (!pkg.equals(p.getPackageName())) return false;
        if (p.getSignature() == null || p.getSignature().isEmpty()) return false;
        try {
            java.security.Signature v = java.security.Signature.getInstance("SHA1withRSA");
            v.initVerify(k);
            v.update(p.getOriginalJson().getBytes(StandardCharsets.UTF_8));
            return v.verify(Base64.decode(p.getSignature(), Base64.DEFAULT));
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * {configured:false} khi chưa có PLAY_LICENSE_KEY; ngược lại {configured:true, products:[id gói có chữ ký hợp lệ]}:
     * gói đăng ký (Plus / Pro) và gói mua một lần (Ultimate).
     */
    @PluginMethod
    public void subs(PluginCall call) {
        PublicKey k = licenseKey();
        if (k == null) {
            JSObject r = new JSObject();
            r.put("configured", false);
            call.resolve(r);
            return;
        }
        String pkg = getContext().getPackageName();
        AtomicBoolean done = new AtomicBoolean(false);
        BillingClient client = BillingClient.newBuilder(getContext())
            .setListener((res, list) -> {})
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .build();
        client.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(BillingResult result) {
                if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    if (done.compareAndSet(false, true)) call.reject("BILLING_" + result.getResponseCode());
                    client.endConnection();
                    return;
                }
                JSArray ids = new JSArray();
                client.queryPurchasesAsync(
                    QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build(),
                    (res, purchases) -> {
                        if (res.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                            if (done.compareAndSet(false, true)) call.reject("BILLING_" + res.getResponseCode());
                            client.endConnection();
                            return;
                        }
                        for (Purchase p : purchases) {
                            if (p.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
                            if (!validPurchase(p, pkg, k)) continue;
                            for (String id : p.getProducts()) ids.put(id);
                        }
                        client.queryPurchasesAsync(
                            QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build(),
                            (res2, once) -> {
                                if (!done.compareAndSet(false, true)) return;
                                if (res2.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                                    for (Purchase p : once) {
                                        if (p.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
                                        if (!validPurchase(p, pkg, k)) continue;
                                        for (String id : p.getProducts()) ids.put(id);
                                    }
                                }
                                JSObject r = new JSObject();
                                r.put("configured", true);
                                r.put("products", ids);
                                call.resolve(r);
                                client.endConnection();
                            });
                    });
            }

            @Override
            public void onBillingServiceDisconnected() {
                if (done.compareAndSet(false, true)) call.reject("BILLING_DISCONNECTED");
            }
        });
    }
}
