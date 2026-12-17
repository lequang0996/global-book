package com.fws.globalbook;

import android.content.Context;
import java.io.File;

/** File model giọng AI (KorvaTTS) trên máy: files/korva/{onnx/*.onnx, onnx/tts.json, onnx/unicode_indexer.json, voice_styles/*.json}. */
public final class VoiceFiles {
    public static final String[] MODELS = { "duration_predictor", "text_encoder", "vector_estimator", "vocoder" };

    private VoiceFiles() {}

    public static File dir(Context c) {
        return new File(c.getFilesDir(), "korva");
    }

    /** Đủ file model + có thư mục giọng. */
    public static boolean installed(Context c) {
        File d = new File(dir(c), "onnx");
        for (String m : MODELS) if (!new File(d, m + ".onnx").isFile()) return false;
        return new File(d, "tts.json").isFile() && new File(d, "unicode_indexer.json").isFile() && new File(dir(c), "voice_styles").isDirectory();
    }
}
