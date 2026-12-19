package com.fws.globalbook;

import java.nio.FloatBuffer;
import java.nio.LongBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;

/**
 * HachimiMT (Marian zh→vi, ONNX int8) chạy bằng ONNX Runtime gốc (NEON, nhiều luồng) thay cho onnxruntime-web WASM 1 luồng
 * trong WebView: cùng thuật toán với `mt.worker.ts` (giải mã tham lam theo lô, KV cache của decoder merged), nhanh hơn nhiều lần
 * nên mỗi chương xong sớm, CPU được nghỉ (đỡ hao pin). Không phụ thuộc Android để thử được trên máy tính.
 */
final class MtCore implements AutoCloseable {
    private final OrtEnvironment env = OrtEnvironment.getEnvironment();
    private final OrtSession enc;
    private final OrtSession dec;
    private final String encOut;
    private final List<String> decOuts;
    private final Set<String> decIns;

    MtCore(String encPath, String decPath, int threads) throws OrtException {
        OrtSession.SessionOptions so = new OrtSession.SessionOptions();
        so.setIntraOpNumThreads(Math.max(1, threads));
        so.setInterOpNumThreads(1);
        // không cho luồng phụ quay chờ (spin) giữa các phép tính: quay chờ đốt CPU = hao pin, mà decoder từng bước rất nhỏ
        so.addConfigEntry("session.intra_op.allow_spinning", "0");
        so.addConfigEntry("session.inter_op.allow_spinning", "0");
        so.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
        enc = env.createSession(encPath, so);
        dec = env.createSession(decPath, so);
        encOut = enc.getOutputNames().iterator().next();
        decOuts = new ArrayList<>(dec.getOutputNames());
        decIns = dec.getInputNames();
    }

    /** Dịch một lô câu (đã mã hoá thành id). Trả về id đầu ra mỗi câu (không gồm eos). */
    long[][] translate(long[][] ids, int pad, int eos, int heads, int dim, int layers, int maxOut) throws OrtException {
        final int B = ids.length;
        int S = 1;
        for (long[] r : ids) S = Math.max(S, r.length);
        long[] inp = new long[B * S];
        long[] mask = new long[B * S];
        Arrays.fill(inp, pad);
        for (int b = 0; b < B; b++) {
            for (int i = 0; i < ids[b].length; i++) {
                inp[b * S + i] = ids[b][i];
                mask[b * S + i] = 1;
            }
        }
        long[][] res = new long[B][];
        List<List<Long>> acc = new ArrayList<>();
        for (int b = 0; b < B; b++) acc.add(new ArrayList<>());

        List<AutoCloseable> owned = new ArrayList<>();
        OrtSession.Result firstR = null, prevR = null;
        try {
            OnnxTensor inT = OnnxTensor.createTensor(env, LongBuffer.wrap(inp), new long[] {B, S});
            owned.add(inT);
            OnnxTensor maskT = OnnxTensor.createTensor(env, LongBuffer.wrap(mask), new long[] {B, S});
            owned.add(maskT);
            Map<String, OnnxTensor> ef = new HashMap<>();
            ef.put("input_ids", inT);
            ef.put("attention_mask", maskT);
            OrtSession.Result er = enc.run(ef);
            owned.add(er);
            OnnxTensor hidden = (OnnxTensor) er.get(encOut).get();

            Map<String, OnnxTensor> past = new HashMap<>();
            OnnxTensor z0 = OnnxTensor.createTensor(env, FloatBuffer.allocate(0), new long[] {B, heads, 0, dim});
            owned.add(z0);
            OnnxTensor zS = OnnxTensor.createTensor(env, FloatBuffer.allocate(B * heads * S * dim), new long[] {B, heads, S, dim});
            owned.add(zS);
            for (int l = 0; l < layers; l++) {
                past.put("past_key_values." + l + ".decoder.key", z0);
                past.put("past_key_values." + l + ".decoder.value", z0);
                past.put("past_key_values." + l + ".encoder.key", zS);
                past.put("past_key_values." + l + ".encoder.value", zS);
            }
            boolean[] done = new boolean[B];
            long[] cur = new long[B]; // decoder_start = pad (0)
            Arrays.fill(cur, pad);
            boolean first = true;
            for (int step = 0; step < maxOut; step++) {
                OnnxTensor curT = OnnxTensor.createTensor(env, LongBuffer.wrap(cur), new long[] {B, 1});
                OnnxTensor useT = OnnxTensor.createTensor(env, new boolean[] {!first});
                Map<String, OnnxTensor> feed = new HashMap<>();
                for (Map.Entry<String, OnnxTensor> e : past.entrySet()) if (decIns.contains(e.getKey())) feed.put(e.getKey(), e.getValue());
                feed.put("encoder_attention_mask", maskT);
                feed.put("input_ids", curT);
                feed.put("encoder_hidden_states", hidden);
                if (decIns.contains("use_cache_branch")) feed.put("use_cache_branch", useT);
                OrtSession.Result r;
                try {
                    r = dec.run(feed);
                } finally {
                    curT.close();
                    useT.close();
                }
                OnnxTensor logits = (OnnxTensor) r.get(0);
                long[] shape = logits.getInfo().getShape();
                int T = (int) shape[1];
                int V = (int) shape[2];
                FloatBuffer data = logits.getFloatBuffer();
                long[] next = new long[B];
                boolean all = true;
                for (int b = 0; b < B; b++) {
                    if (done[b]) {
                        next[b] = pad;
                        continue;
                    }
                    int base = (b * T + (T - 1)) * V;
                    float best = Float.NEGATIVE_INFINITY;
                    int arg = eos;
                    for (int v = 0; v < V; v++) {
                        if (v == pad) continue; // pad không bao giờ là chữ ra
                        float x = data.get(base + v);
                        if (x > best) {
                            best = x;
                            arg = v;
                        }
                    }
                    if (arg == eos) done[b] = true;
                    else acc.get(b).add((long) arg);
                    next[b] = arg;
                    if (!done[b]) all = false;
                }
                for (int k = 1; k < decOuts.size(); k++) {
                    String n = decOuts.get(k);
                    if (first || n.contains(".decoder.")) past.put(n.replace("present", "past_key_values"), (OnnxTensor) r.get(n).get());
                }
                // kết quả bước trước không còn dùng (KV decoder đã thay bằng bước này); bước đầu giữ tới cuối (KV encoder)
                if (prevR != null && prevR != firstR) prevR.close();
                if (first) firstR = r;
                prevR = r;
                first = false;
                cur = next;
                if (all) break;
            }
        } finally {
            if (prevR != null && prevR != firstR) prevR.close();
            if (firstR != null) firstR.close();
            for (int i = owned.size() - 1; i >= 0; i--) {
                try {
                    owned.get(i).close();
                } catch (Exception ignored) {
                }
            }
        }
        for (int b = 0; b < B; b++) {
            List<Long> l = acc.get(b);
            long[] a = new long[l.size()];
            for (int i = 0; i < a.length; i++) a[i] = l.get(i);
            res[b] = a;
        }
        return res;
    }

    @Override
    public void close() {
        try {
            enc.close();
        } catch (Exception ignored) {
        }
        try {
            dec.close();
        } catch (Exception ignored) {
        }
    }
}
