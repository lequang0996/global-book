-keep class ai.onnxruntime.** { *; }
-dontwarn ai.onnxruntime.**
# nạp bằng tên từ app chính (VoiceModule)
-keep class com.fws.globalbook.voice.AiSpeaker { public <init>(android.content.Context); }
-keep class com.fws.globalbook.voice.KorvaTts { public static void release(); }
