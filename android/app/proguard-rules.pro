# Global Book — quy tắc R8
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod
-renamesourcefileattribute SourceFile

# Capacitor: plugin được gọi qua reflection từ cầu nối JS
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod public *;
    @com.getcapacitor.annotation.PermissionCallback *;
    @com.getcapacitor.annotation.ActivityCallback *;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class org.apache.cordova.** { *; }

# Google Mobile Ads / UMP / Play Billing / Play In-App Update
-keep class com.google.android.gms.ads.** { *; }
-keep class com.google.android.ump.** { *; }
-keep class com.android.billingclient.** { *; }
-keep class com.google.android.play.core.** { *; }
-dontwarn com.google.android.gms.**
-dontwarn com.google.android.play.core.**

# WorkManager (used by the ads/Play libraries) builds its Room database by reflection (WorkDatabase_Impl).
# Without these rules R8 strips the generated class / constructor and the release app crashes at startup
# ("Failed to create an instance of androidx.work.impl.WorkDatabase").
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-keep class androidx.work.impl.WorkDatabase_Impl { *; }
-keep class androidx.work.impl.** { *; }
-keep class androidx.startup.** { *; }
-keep class * implements androidx.startup.Initializer { <init>(); }
-dontwarn androidx.work.**

# QuickJS (bộ chạy script của trang truyện): thư viện native gọi ngược các lớp Java theo tên qua JNI
-keep class com.whl.quickjs.** { *; }
-dontwarn com.whl.quickjs.**

# ONNX Runtime (giọng đọc AI): thư viện native gọi các lớp Java theo tên qua JNI
-keep class ai.onnxruntime.** { *; }
-dontwarn ai.onnxruntime.**
# mô-đun giọng đọc (voice/) nạp bằng tên
-keep class com.fws.globalbook.AiVoice { *; }
-keep class com.fws.globalbook.AiVoice$Done { *; }
-keep class com.fws.globalbook.VoiceFiles { *; }
-keep class com.fws.globalbook.voice.AiSpeaker { public <init>(android.content.Context); }
-keep class com.fws.globalbook.voice.KorvaTts { public static void release(); }
