// Nhân LAC (BiGRU + FC + CRF) bằng WebAssembly SIMD — AssemblyScript.
// Biên dịch: npx asc scripts/wasm/lac.as.ts -O3 --runtime stub --enable simd --noAssert --initialMemory 32 -o lac.wasm
// Mọi con trỏ là byte offset trong bộ nhớ do JS quản lý (bắt đầu từ 1 MiB). Phép tính làm bằng float32 giống NumPy;
// sigmoid/tanh tính bằng float64 rồi làm tròn về float32 (giống bản JS tham chiếu).

@inline function hsum(a: v128): f32 {
  return (f32x4.extract_lane(a, 0) + f32x4.extract_lane(a, 1)) + (f32x4.extract_lane(a, 2) + f32x4.extract_lane(a, 3));
}

// out[j*outStride + r] = W[r]·X[j*xStride] (+ bias[r] nếu bias != 0); cols chia hết cho 4; stride tính theo số float
export function gemm(w: usize, x: usize, out: usize, rows: i32, cols: i32, bias: usize, n: i32, xStride: i32, outStride: i32): void {
  const cb = <usize>cols << 2;
  const xs = <usize>xStride << 2;
  let j = 0;
  for (; j + 4 <= n; j += 4) {
    const x0 = x + <usize>j * xs, x1 = x0 + xs, x2 = x1 + xs, x3 = x2 + xs;
    const o0 = out + ((<usize>j * <usize>outStride) << 2);
    const os = <usize>outStride << 2;
    let r = 0;
    // 2 hàng trọng số × 4 vector: mỗi lần nạp dùng lại cho 8 phép nhân
    for (; r + 2 <= rows; r += 2) {
      let a0 = f32x4.splat(0), a1 = f32x4.splat(0), a2 = f32x4.splat(0), a3 = f32x4.splat(0);
      let b0 = f32x4.splat(0), b1 = f32x4.splat(0), b2 = f32x4.splat(0), b3 = f32x4.splat(0);
      const wr = w + <usize>r * cb, wq = wr + cb;
      for (let i: usize = 0; i < cb; i += 16) {
        const v0 = v128.load(x0 + i), v1 = v128.load(x1 + i), v2 = v128.load(x2 + i), v3 = v128.load(x3 + i);
        const wv = v128.load(wr + i), wu = v128.load(wq + i);
        a0 = f32x4.add(a0, f32x4.mul(wv, v0));
        a1 = f32x4.add(a1, f32x4.mul(wv, v1));
        a2 = f32x4.add(a2, f32x4.mul(wv, v2));
        a3 = f32x4.add(a3, f32x4.mul(wv, v3));
        b0 = f32x4.add(b0, f32x4.mul(wu, v0));
        b1 = f32x4.add(b1, f32x4.mul(wu, v1));
        b2 = f32x4.add(b2, f32x4.mul(wu, v2));
        b3 = f32x4.add(b3, f32x4.mul(wu, v3));
      }
      let s0 = hsum(a0), s1 = hsum(a1), s2 = hsum(a2), s3 = hsum(a3);
      let t0 = hsum(b0), t1 = hsum(b1), t2 = hsum(b2), t3 = hsum(b3);
      if (bias) {
        const ba = load<f32>(bias + (<usize>r << 2)), bb = load<f32>(bias + (<usize>(r + 1) << 2));
        s0 += ba; s1 += ba; s2 += ba; s3 += ba;
        t0 += bb; t1 += bb; t2 += bb; t3 += bb;
      }
      const ro = <usize>r << 2;
      store<f32>(o0 + ro, s0); store<f32>(o0 + ro + 4, t0);
      store<f32>(o0 + os + ro, s1); store<f32>(o0 + os + ro + 4, t1);
      store<f32>(o0 + 2 * os + ro, s2); store<f32>(o0 + 2 * os + ro + 4, t2);
      store<f32>(o0 + 3 * os + ro, s3); store<f32>(o0 + 3 * os + ro + 4, t3);
    }
    for (; r < rows; r++) {
      let a0 = f32x4.splat(0), a1 = f32x4.splat(0), a2 = f32x4.splat(0), a3 = f32x4.splat(0);
      const wr = w + <usize>r * cb;
      for (let i: usize = 0; i < cb; i += 16) {
        const wv = v128.load(wr + i);
        a0 = f32x4.add(a0, f32x4.mul(wv, v128.load(x0 + i)));
        a1 = f32x4.add(a1, f32x4.mul(wv, v128.load(x1 + i)));
        a2 = f32x4.add(a2, f32x4.mul(wv, v128.load(x2 + i)));
        a3 = f32x4.add(a3, f32x4.mul(wv, v128.load(x3 + i)));
      }
      let s0 = hsum(a0), s1 = hsum(a1), s2 = hsum(a2), s3 = hsum(a3);
      if (bias) {
        const b = load<f32>(bias + (<usize>r << 2));
        s0 += b; s1 += b; s2 += b; s3 += b;
      }
      const ro = <usize>r << 2;
      store<f32>(o0 + ro, s0);
      store<f32>(o0 + os + ro, s1);
      store<f32>(o0 + 2 * os + ro, s2);
      store<f32>(o0 + 3 * os + ro, s3);
    }
  }
  for (; j < n; j++) {
    const x0 = x + <usize>j * xs;
    const o0 = out + ((<usize>j * <usize>outStride) << 2);
    for (let r = 0; r < rows; r++) {
      let a0 = f32x4.splat(0);
      const wr = w + <usize>r * cb;
      for (let i: usize = 0; i < cb; i += 16) a0 = f32x4.add(a0, f32x4.mul(v128.load(wr + i), v128.load(x0 + i)));
      let s0 = hsum(a0);
      if (bias) s0 += load<f32>(bias + (<usize>r << 2));
      store<f32>(o0 + (<usize>r << 2), s0);
    }
  }
}

@inline function sig(x: f32): f32 {
  return <f32>(1.0 / (1.0 + Math.exp(-<f64>x)));
}

// Một chiều GRU cho B câu chạy song song (lens giảm dần). xw: [B][Tmax][768] (đã cộng bias đầu vào), dirOff = 0|384.
// brec: 384 float bias hồi quy (z|r|h). Ghi h vào out: [B][Tmax][256] tại outOff = 0|128. H: B*128, UH: B*384 (tạm).
export function gru(xw: usize, Tmax: i32, dirOff: i32, B: i32, lens: usize, u: usize, brec: usize, reverse: i32, out: usize, outOff: i32, H: usize, UH: usize): void {
  memory.fill(H, 0, <usize>B * 512);
  for (let t = 0; t < Tmax; t++) {
    let nA = 0;
    while (nA < B && load<i32>(lens + (<usize>nA << 2)) > t) nA++;
    if (!nA) break;
    gemm(u, H, UH, 384, 128, 0, nA, 128, 384);
    for (let b = 0; b < nA; b++) {
      const L = load<i32>(lens + (<usize>b << 2));
      const tt = reverse ? L - 1 - t : t;
      const xo = xw + ((<usize>b * <usize>Tmax * 768 + <usize>tt * 768 + <usize>dirOff) << 2);
      const uo = UH + <usize>b * 1536;
      const ho = H + <usize>b * 512;
      for (let k: usize = 0; k < 128; k++) {
        const kb = k << 2;
        const z = sig((load<f32>(xo + kb) + load<f32>(uo + kb)) + load<f32>(brec + kb));
        const r = sig((load<f32>(xo + 512 + kb) + load<f32>(uo + 512 + kb)) + load<f32>(brec + 512 + kb));
        const c = <f32>Math.tanh(<f64>(load<f32>(xo + 1024 + kb) + r * (load<f32>(uo + 1024 + kb) + load<f32>(brec + 1024 + kb))));
        const h = load<f32>(ho + kb);
        store<f32>(ho + kb, z * h + (<f32>1.0 - z) * c);
      }
      memory.copy(out + ((<usize>b * <usize>Tmax * 256 + <usize>tt * 256 + <usize>outOff) << 2), ho, 512);
    }
  }
}

// CRF Viterbi một câu: lg [T][59], trans [59][59] (prev, cur). Ghi nhãn vào path (i32[T]). back: i16[T*59], sc: f32[2*59] (tạm)
export function viterbi(lg: usize, T: i32, trans: usize, back: usize, sc: usize, path: usize): void {
  const N = 59;
  let cur = sc, nxt = sc + 59 * 4;
  memory.copy(cur, lg, 59 * 4);
  for (let t = 1; t < T; t++) {
    const lo = lg + (<usize>t * 59 << 2);
    const bo = back + (<usize>t * 59 << 1);
    for (let c = 0; c < N; c++) {
      let best = -Infinity as f32;
      let bi = 0;
      for (let p = 0; p < N; p++) {
        const v: f32 = load<f32>(cur + (<usize>p << 2)) + load<f32>(trans + (<usize>(p * N + c) << 2));
        if (v > best) { best = v; bi = p; }
      }
      store<i16>(bo + (<usize>c << 1), <i16>bi);
      store<f32>(nxt + (<usize>c << 2), best + load<f32>(lo + (<usize>c << 2)));
    }
    const tmp = cur; cur = nxt; nxt = tmp;
  }
  let bi = 0;
  for (let c = 1; c < N; c++) if (load<f32>(cur + (<usize>c << 2)) > load<f32>(cur + (<usize>bi << 2))) bi = c;
  store<i32>(path + (<usize>(T - 1) << 2), bi);
  for (let t = T - 2; t >= 0; t--) {
    bi = <i32>load<i16>(back + (<usize>((t + 1) * N + bi) << 1));
    store<i32>(path + (<usize>t << 2), bi);
  }
}
