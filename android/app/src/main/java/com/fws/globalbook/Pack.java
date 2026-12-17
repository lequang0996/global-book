package com.fws.globalbook;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Giải mã một phần tài nguyên đóng gói trên GitHub (cùng định dạng và khoá với src/core/pack.ts):
 * "GBP1" + 12 byte IV + bản mã AES-GCM 256 (kèm tag 16 byte).
 */
final class Pack {
    private static final byte[] K = { 98, 97, -103, 120, 107, -70, -116, -26, 13, -90, 25, -116, -63, 57, -20, 27, 86, -25, -74, 107, 24, 67, 30, -59, -118, -65, 95, 103, 26, -99, -30, 114 };
    private static final byte[] X = { -62, 29, 81, 69, 61, 91, -61, 39, -85, 20, 24, -93, 20, -40, 104, -122, 28, -83, 97, 56, -39, -121, 81, -124, -47, 94, -51, 70, -97, -49, 21, 35 };

    private Pack() {}

    static byte[] open(byte[] part, int len) throws Exception {
        if (len < 32 || part[0] != 'G' || part[1] != 'B' || part[2] != 'P' || part[3] != '1') throw new java.io.IOException("PACK_FORMAT");
        byte[] key = new byte[32];
        for (int i = 0; i < 32; i++) key[i] = (byte) (K[i] ^ X[i]);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, part, 4, 12));
        return c.doFinal(part, 16, len - 16);
    }
}
