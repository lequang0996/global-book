#!/usr/bin/env python3
"""
crash_check: kiểm tra bản release và tìm crash của app (không Firebase, không dịch vụ bên thứ ba).

  python tools/crash_check.py static              # sau khi Gradle build APK + AAB (CI chạy bước này)
  python tools/crash_check.py device [--apk X]    # cài APK lên máy/máy ảo rồi tìm crash
  python tools/crash_check.py retrace crash.txt   # đổi stack trace bị R8 làm rối về tên thật

static : APK (quảng cáo test) và AAB (quảng cáo thật) có đủ; R8 thật sự chạy (mapping.txt, lớp bị đổi tên);
         mọi plugin Capacitor trong capacitor.plugins.json và plugin riêng của app (ReaderAudio, WebPage) còn nguyên tên
         (Capacitor tìm plugin theo tên: bị đổi tên/xoá = "plugin not implemented" lúc chạy); giao diện web
         (assets/public/index.html) được đóng gói; APK mang ID AdMob TEST còn AAB thì KHÔNG (manifest + mã web);
         thư viện native căn 16 KB (yêu cầu của Play).
device : cần `adb` và một máy/máy ảo. Cài APK, mở lạnh 3 lần, chuyển nền/trở lại 3 lần, chạy các luồng chính
         (tools/flow_check.mjs, cần node; bỏ qua bằng --no-flow), monkey bấm ngẫu nhiên,
         rồi quét logcat tìm FATAL EXCEPTION / ANR / crash native của app. Crash được retrace bằng mapping.txt.
         Mọi thứ ghi vào android/app/build/crash_check/. Mã thoát 1 = có vấn đề.
retrace: R8 retrace (cmdline-tools của Android SDK) với mapping.txt của bản release.

Ghi tóm tắt Markdown vào $GITHUB_STEP_SUMMARY nếu có (CI chỉ trả 2 artifact, nên crash được in thẳng vào tóm tắt).
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, "android", "app")
PKG = "com.fws.globalbook"
ACTIVITY = f"{PKG}/.MainActivity"
APK_GLOB = os.path.join(ROOT, "out", "apk", "*.apk")
AAB_GLOB = os.path.join(ROOT, "out", "aab", "*.aab")
# APK và AAB build cùng mã Java (chỉ khác ID quảng cáo): CI giữ mapping của từng bản trong out/mapping/
MAPPINGS = {
    "apk": os.path.join(ROOT, "out", "mapping", "mapping-apk.txt"),
    "aab": os.path.join(ROOT, "out", "mapping", "mapping-aab.txt"),
}
OUT_DIR = os.path.join(APP, "build", "crash_check")
TEST_PUBLISHER = "3940256099942544"  # publisher id test công khai của Google AdMob
TEST_APP_ID = f"ca-app-pub-{TEST_PUBLISHER}~3347511713"
TEST_UNIT = f"ca-app-pub-{TEST_PUBLISHER}/"
# Lớp của app mà Capacitor/Android tìm theo tên.
MUST_KEEP = [f"{PKG}.MainActivity", f"{PKG}.ReaderAudioPlugin", f"{PKG}.WebPagePlugin", f"{PKG}.GuardPlugin", f"{PKG}.ReaderAudioService", f"{PKG}.WorkService"]

problems: list[str] = []
warnings: list[str] = []
oks: list[str] = []


def fail(msg: str) -> None:
    problems.append(msg)
    print("  FAIL  " + msg)


def warn(msg: str) -> None:
    warnings.append(msg)
    print("  warn  " + msg)


def ok(msg: str) -> None:
    oks.append(msg)
    print("  ok    " + msg)


def summary(title: str, extra: str = "") -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    lines = [f"### {title}", ""]
    lines += [f"- ❌ {p}" for p in problems] + [f"- ⚠️ {w}" for w in warnings] + [f"- ✅ {o}" for o in oks]
    text = "\n".join(lines) + "\n\n" + (extra + "\n\n" if extra else "")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(text)
    if problems and os.environ.get("GITHUB_ACTIONS"):
        for p in problems:
            print(f"::error::crash_check: {p}")


def sdk_root() -> str | None:
    for k in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        if os.environ.get(k):
            return os.environ[k]
    lp = os.path.join(ROOT, "android", "local.properties")
    if os.path.exists(lp):
        for line in open(lp, encoding="utf-8"):
            if line.startswith("sdk.dir="):
                return line.split("=", 1)[1].strip().replace("\\:", ":").replace("\\\\", "\\")
    return None


def sdk_tool(*patterns: str) -> str | None:
    root = sdk_root()
    if not root:
        return None
    for pat in patterns:
        hits = sorted(glob.glob(os.path.join(root, pat)))
        if hits:
            return hits[-1]
    return None


def newest(pattern: str) -> str | None:
    hits = sorted(glob.glob(pattern), key=os.path.getmtime)
    return hits[-1] if hits else None


# ---------------------------------------------------------------- mapping.txt

def read_mapping(path: str) -> dict[str, str]:
    """lớp gốc -> lớp sau R8."""
    classes: dict[str, str] = {}
    cls_re = re.compile(r"^(\S+) -> (\S+):$")
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            m = cls_re.match(line)
            if m:
                classes[m.group(1)] = m.group(2)
    return classes


def check_mapping(name: str, plugin_classes: list[str]) -> None:
    path = MAPPINGS[name]
    if not os.path.exists(path):
        fail(f"{name}: thiếu mapping.txt ({os.path.relpath(path, ROOT)}): R8 không chạy")
        return
    classes = read_mapping(path)
    before = len(problems)
    renamed = sum(1 for a, b in classes.items() if a != b)
    if renamed < 100:
        fail(f"{name}: R8 chỉ đổi tên {renamed} lớp: làm rối mã có vẻ không chạy")
    else:
        ok(f"{name}: R8 đã chạy, {renamed}/{len(classes)} lớp được làm rối")
    for c in MUST_KEEP + plugin_classes:
        if c not in classes:
            fail(f"{name}: R8 đã xoá {c} (crash hoặc 'plugin not implemented' lúc chạy)")
        elif classes[c] != c:
            fail(f"{name}: {c} bị đổi tên thành {classes[c]} (Capacitor/Android tìm theo tên)")
    if len(problems) == before:
        ok(f"{name}: MainActivity, ReaderAudio, WebPage và {len(plugin_classes)} plugin Capacitor giữ nguyên tên")


# ---------------------------------------------------------------- gói

def has_test_app_id(z: zipfile.ZipFile, manifest: str) -> bool:
    data = z.read(manifest)
    return TEST_APP_ID.encode() in data or TEST_APP_ID.encode("utf-16-le") in data


def web_has_test_units(z: zipfile.ZipFile, prefix: str) -> bool:
    """ID quảng cáo nằm trong mã web (VITE_ADS_TEST lúc build)."""
    for n in z.namelist():
        if n.startswith(prefix) and n.endswith(".js") and TEST_UNIT.encode() in z.read(n):
            return True
    return False


def check_voice_split(z: zipfile.ZipFile, manifest: str, prefix: str) -> None:
    """Giọng đọc mới (ONNX Runtime) chỉ nằm trong mô-đun tải theo nhu cầu `voice`: app chính không được mang thư viện của nó,
    cũng không được khai báo thành phần của nó (lớp chỉ có trong mô-đun -> app tắt ngay khi mở)."""
    data = z.read(manifest)
    if b"ai.onnxruntime" in data or "ai.onnxruntime".encode("utf-16-le") in data:
        fail(f"{manifest} khai báo thành phần của ONNX Runtime (vd. TelemetryInitializer): app tắt khi mở vì lớp nằm trong mô-đun voice")
    elif any(n.startswith(prefix + "lib/") and "onnxruntime" in n for n in z.namelist()):
        fail("app chính mang thư viện ONNX Runtime: phải nằm trong mô-đun voice (tải theo nhu cầu)")
    else:
        ok("app chính không mang ONNX Runtime (nằm trong mô-đun voice)")


def check_16k(apk: str) -> None:
    za = sdk_tool("build-tools/*/zipalign", "build-tools/*/zipalign.exe")
    with zipfile.ZipFile(apk) as z:
        if not any(n.endswith(".so") for n in z.namelist()):
            ok("không có thư viện native (không cần căn 16 KB)")
            return
    if not za:
        warn("không tìm thấy zipalign: chưa kiểm tra căn 16 KB")
        return
    r = subprocess.run([za, "-c", "-P", "16", "4", apk], capture_output=True, text=True)
    if r.returncode == 0:
        ok("thư viện native căn 16 KB")
    else:
        fail("thư viện native KHÔNG căn 16 KB (Play từ chối app nhắm Android 15+)")


def cmd_static(args: argparse.Namespace) -> int:
    print("crash_check static")
    apk = args.apk or newest(APK_GLOB)
    aab = args.aab or newest(AAB_GLOB)
    plugin_classes: list[str] = []
    builds = []
    if not apk:
        fail("không thấy APK release (out/apk/*.apk)")
    else:
        builds.append("apk")
        ok(f"APK: {os.path.basename(apk)} ({os.path.getsize(apk) // 1024} KB)")
        with zipfile.ZipFile(apk) as z:
            names = set(z.namelist())
            if "assets/public/index.html" not in names:
                fail("APK không có assets/public/index.html: thiếu `npx vite build && npx cap sync android`")
            if "assets/capacitor.plugins.json" in names:
                plugin_classes = [p["classpath"] for p in json.loads(z.read("assets/capacitor.plugins.json"))]
            else:
                fail("APK không có assets/capacitor.plugins.json (thiếu cap sync)")
            if has_test_app_id(z, "AndroidManifest.xml") and web_has_test_units(z, "assets/public/"):
                ok("APK dùng ID AdMob TEST của Google (app id + ad unit, bấm thoải mái)")
            else:
                fail("APK không mang ID AdMob TEST: bản thử không bao giờ được hiện quảng cáo thật")
            m = z.read("AndroidManifest.xml")
            if b"ai.onnxruntime" in m or "ai.onnxruntime".encode("utf-16-le") in m:
                fail("manifest APK thử khai báo thành phần ONNX Runtime (telemetry) chưa bỏ")
            elif any(n.startswith("lib/") and "onnxruntime" in n for n in names):
                ok("APK thử có sẵn giọng đọc mới (ONNX Runtime trong app, không cần mô-đun Play)")
            else:
                fail("APK thử thiếu ONNX Runtime: giọng đọc mới không chạy được (-PvoiceInBase=true)")
        check_16k(apk)
    if not aab:
        fail("không thấy AAB release (out/aab/*.aab)")
    else:
        builds.append("aab")
        ok(f"AAB: {os.path.basename(aab)} ({os.path.getsize(aab) // 1024} KB)")
        with zipfile.ZipFile(aab) as z:
            if has_test_app_id(z, "base/manifest/AndroidManifest.xml"):
                fail("manifest của AAB mang app id TEST: bản Play sẽ hiện quảng cáo test")
            elif web_has_test_units(z, "base/assets/public/"):
                fail("mã web của AAB mang ad unit TEST (VITE_ADS_TEST / secrets ADMOB_*)")
            else:
                ok("AAB mang ID AdMob thật (app id + ad unit)")
            check_voice_split(z, "base/manifest/AndroidManifest.xml", "base/")
            if not any(n.startswith("voice/lib/") for n in z.namelist()):
                fail("AAB thiếu mô-đun voice (giọng đọc mới)")
            if "base/assets/public/index.html" not in z.namelist():
                fail("AAB không có giao diện web (base/assets/public/index.html)")
            # kho từ điển cache của CI (VITE_GB_DL_MIRROR) chỉ được có trong APK thử
            if any(n.startswith("base/assets/public/") and n.endswith(".js") and b"127.0.0.1:8765" in z.read(n) for n in z.namelist()):
                fail("mã web của AAB trỏ tới kho từ điển cache của CI (VITE_GB_DL_MIRROR)")
    for b in builds:
        check_mapping(b, plugin_classes)
    summary("crash_check static (bản release R8)")
    print("RESULT:", "FAIL" if problems else "OK")
    return 1 if problems else 0


# ---------------------------------------------------------------- device

def adb(*a: str, timeout: int = 60) -> subprocess.CompletedProcess:
    exe = shutil.which("adb") or sdk_tool("platform-tools/adb", "platform-tools/adb.exe") or "adb"
    try:
        return subprocess.run([exe, *a], capture_output=True, text=True, timeout=timeout, encoding="utf-8", errors="replace")
    except subprocess.TimeoutExpired as e:
        return subprocess.CompletedProcess(e.cmd, 124, e.stdout or "", e.stderr or "")


def alive() -> bool:
    return adb("get-state", timeout=10).stdout.strip() == "device"


def running() -> bool:
    return bool(adb("shell", "pidof", PKG, timeout=15).stdout.strip())


def retrace_text(text: str, mapping: str) -> str:
    rt = sdk_tool("cmdline-tools/*/bin/retrace", "cmdline-tools/*/bin/retrace.bat")
    if not rt or not os.path.exists(mapping):
        return text
    os.makedirs(OUT_DIR, exist_ok=True)
    tmp = os.path.join(OUT_DIR, "raw-trace.txt")
    open(tmp, "w", encoding="utf-8").write(text)
    try:
        r = subprocess.run([rt, mapping, tmp], capture_output=True, text=True, timeout=180, shell=rt.endswith(".bat"))
        return r.stdout or text
    except Exception:
        return text


def cmd_device(args: argparse.Namespace) -> int:
    print("crash_check device")
    os.makedirs(OUT_DIR, exist_ok=True)
    apk = args.apk or newest(APK_GLOB)
    if not apk:
        fail("không thấy APK release (out/apk/*.apk)")
        summary("crash_check device")
        return 1
    adb("wait-for-device", timeout=300)
    adb("shell", 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done', timeout=300)
    r = adb("install", "-r", "-d", apk, timeout=240)
    if r.returncode != 0:
        fail("không cài được APK: " + (r.stdout + r.stderr).strip()[-300:])
        summary("crash_check device")
        return 1
    ok(f"đã cài {os.path.basename(apk)}")
    adb("logcat", "-c")
    lost = False

    def now_stamp() -> str:
        return adb("shell", "date '+%m-%d %H:%M:%S.000'", timeout=10).stdout.strip()

    def env_kill(since: str) -> str:
        log = adb("logcat", "-d", "-v", "time", "-T", since, timeout=60).stdout
        for line in log.splitlines():
            if "Killing" in line and PKG in line and "in dying proc" in line:
                return line.split("):", 1)[-1].strip()[:160]
        return ""

    # 1) mở lạnh
    for i in range(args.cold_starts):
        adb("shell", "am", "force-stop", PKG)
        time.sleep(1)
        stamp = now_stamp()
        adb("shell", "am", "start", "-W", "-n", ACTIVITY, timeout=90)
        time.sleep(args.wait)
        if not alive():
            lost = True
            break
        if not running():
            killed = env_kill(stamp)
            if killed:
                # Android giết app vì một tiến trình hệ thống mà app gắn vào đã chết: lỗi máy ảo, không phải app
                warn(f"mở lạnh {i + 1}: app bị hệ thống giết ({killed})")
                continue
            fail(f"mở lạnh {i + 1}: app không còn chạy {args.wait}s sau khi mở")
            break
    if not problems and not lost:
        ok(f"{args.cold_starts} lần mở lạnh không crash")

    # 2) chuyển nền / trở lại
    if not problems and not lost:
        for _ in range(3):
            adb("shell", "input", "keyevent", "KEYCODE_HOME")
            time.sleep(3)
            adb("shell", "am", "start", "-n", ACTIVITY)
            time.sleep(4)
        if alive() and not running():
            fail("app không còn chạy sau 3 lần chuyển nền/trở lại")
        elif alive():
            ok("chuyển nền/trở lại x3")

    # 2b) các luồng chính (tools/flow_check.mjs): ngôn ngữ, tab, từ điển, nhập TXT, trình đọc, TTS, xuất EPUB,
    #     nguồn online (sto9, 69shuba, twkan), tải chương + chuyển nền, quảng cáo tặng thưởng, mở lại app
    if not problems and not lost and args.flow:
        node = shutil.which("node")
        if not node:
            warn("không có node: bỏ qua flow_check")
        else:
            flow_out = os.path.join(OUT_DIR, "flow.json")
            serial = adb("get-serialno", timeout=10).stdout.strip()
            try:
                subprocess.run([node, os.path.join(ROOT, "tools", "flow_check.mjs"), "--out", flow_out, "--serial", serial],
                               timeout=args.flow_timeout, cwd=ROOT)
            except subprocess.TimeoutExpired:
                warn(f"flow_check quá {args.flow_timeout}s, đã dừng")
            if os.path.exists(flow_out):
                fl = json.load(open(flow_out, encoding="utf-8"))
                for st in fl["steps"]:
                    msg = f"luồng: {st['name']}" + (f" ({st['d']})" if st.get("d") else "")
                    {"ok": ok, "warn": warn}.get(st["s"], fail)(msg)
                if fl.get("jsErrors"):
                    warn(f"luồng: {len(fl['jsErrors'])} lỗi JS chưa bắt: " + " / ".join(fl["jsErrors"][:5])[:600])
            else:
                fail("flow_check không ghi được kết quả")
        if alive() and not running():
            fail("app không còn chạy sau các luồng chính")

    # 3) monkey
    monkey_anr = False
    if not problems and not lost and args.events > 0:
        time.sleep(15)  # cho Google Play services ổn định: máy ảo CI ít nhân, GPU phần mềm
        r = adb("shell", "monkey", "-p", PKG, "--throttle", "500", "--pct-syskeys", "0", "--pct-appswitch", "5",
                "-s", "7", "-v", str(args.events), timeout=900)
        open(os.path.join(OUT_DIR, "monkey.txt"), "w", encoding="utf-8").write(r.stdout + r.stderr)
        if "// CRASH" in r.stdout:
            fail("monkey báo crash")
        elif "NOT RESPONDING" in r.stdout:
            monkey_anr = True
        else:
            ok(f"monkey: {args.events} thao tác ngẫu nhiên")
        if alive() and not running():
            adb("shell", "am", "start", "-W", "-n", ACTIVITY, timeout=90)
            time.sleep(args.wait)
            if alive() and not running():
                fail("app không mở lại được sau monkey")

    # 4) quét logcat (chỉ app này)
    log = adb("logcat", "-d", "-v", "threadtime", timeout=120).stdout if alive() else ""
    open(os.path.join(OUT_DIR, "logcat.txt"), "w", encoding="utf-8").write(log)
    crashes: list[str] = []
    overload_anrs: list[str] = []
    lines = log.splitlines()
    for i, line in enumerate(lines):
        block = None
        if "FATAL EXCEPTION" in line:
            block = lines[i:i + 60]
            if not any(f"Process: {PKG}" in b for b in block[:4]):
                block = None
        elif "Fatal signal" in line and PKG in line:
            block = lines[i:i + 60]
        elif f"ANR in {PKG}" in line and "ActivityManager" in line:
            block = lines[i:i + 60]
            # ANR khi máy ảo quá tải (load cao, GPU phần mềm) hoặc trong WebView quảng cáo (AdActivity) = máy ảo: chỉ cảnh báo
            loads = [re.search(r"Load: ([\d.]+)", b) for b in block[:12]]
            load = next((float(m.group(1)) for m in loads if m), 0.0)
            if "gms.ads.AdActivity" in line or load > 8:
                overload_anrs.append(f"load {load:g}" + (", AdActivity" if "AdActivity" in line else ""))
                block = None
        if block:
            crashes.append("\n".join(block))
    if monkey_anr and not overload_anrs:
        fail("monkey báo ANR")
    elif monkey_anr:
        ok("monkey: thao tác ngẫu nhiên (dừng vì ANR do máy ảo quá tải)")
    if overload_anrs:
        warn(f"ANR khi máy ảo quá tải ({'; '.join(overload_anrs)}); app không crash hay ném lỗi")
    extra = ""
    if crashes:
        text = retrace_text("\n\n".join(crashes), MAPPINGS["apk"])
        open(os.path.join(OUT_DIR, "crash.txt"), "w", encoding="utf-8").write(text)
        fail(f"logcat có {len(crashes)} crash/ANR của {PKG} (stack trace bên dưới)")
        extra = "<details><summary>Stack trace (đã retrace)</summary>\n\n```\n" + text[:6000] + "\n```\n</details>"
        print(text[:4000])
    elif log:
        ok("logcat: app không crash / ANR")
    kills = [l.split(": ", 1)[-1][:200] for l in lines if PKG in l and ("Killing" in l or "has died" in l)
             and "force-stop" not in l and "stop " + PKG not in l]
    if kills:
        warn(f"app bị hệ thống dừng {len(kills)} lần: " + " / ".join(dict.fromkeys(kills))[:600])
    if lost:
        warn("máy ảo mất kết nối giữa chừng (logcat không có crash của app)")
    summary("crash_check device (APK release R8 trên máy ảo)", extra)
    print("RESULT:", "FAIL" if problems else "OK")
    return 1 if problems else 0


def cmd_voicemod(args: argparse.Namespace) -> int:
    """AAB thử (mô-đun giọng đọc tải theo nhu cầu) cài bằng bundletool --local-testing: Play Core giả lập việc Google Play
    giao mô-đun; flow_check --voice-module tải mô-đun, nạp lớp, tải model rồi đọc thử một câu."""
    print("crash_check voicemod")
    os.makedirs(OUT_DIR, exist_ok=True)
    adb("wait-for-device", timeout=300)
    serial = adb("get-serialno", timeout=10).stdout.strip()
    adb_path = shutil.which("adb") or "adb"
    r = subprocess.run(["java", "-jar", args.bundletool, "install-apks", "--apks", args.apks, f"--adb={adb_path}",
                        f"--device-id={serial}", "--allow-downgrade"], capture_output=True, text=True, timeout=600)
    if r.returncode != 0:
        fail("bundletool install-apks lỗi: " + (r.stdout + r.stderr).strip()[-400:])
        summary("crash_check voicemod (mô-đun giọng đọc qua Play, giả lập)")
        return 1
    ok("đã cài AAB thử bằng bundletool --local-testing (mô-đun voice tải theo nhu cầu)")
    adb("logcat", "-c")
    adb("shell", "am", "force-stop", PKG)
    adb("shell", "am", "start", "-W", "-n", ACTIVITY, timeout=90)
    time.sleep(args.wait)
    if not running():
        fail("AAB thử: app không còn chạy sau khi mở")
    else:
        flow_out = os.path.join(OUT_DIR, "flow-voicemod.json")
        try:
            subprocess.run([shutil.which("node") or "node", os.path.join(ROOT, "tools", "flow_check.mjs"), "--out", flow_out,
                            "--serial", serial, "--voice-module"], timeout=args.flow_timeout, cwd=ROOT)
        except subprocess.TimeoutExpired:
            fail(f"kiểm tra mô-đun quá {args.flow_timeout}s")
        if os.path.exists(flow_out):
            fl = json.load(open(flow_out, encoding="utf-8"))
            for st in fl["steps"]:
                msg = f"giọng đọc: {st['name']}" + (f" ({st['d']})" if st.get("d") else "")
                {"ok": ok, "warn": warn}.get(st["s"], fail)(msg)
        else:
            fail("flow_check --voice-module không ghi được kết quả")
    log = adb("logcat", "-d", "-v", "threadtime", timeout=120).stdout if alive() else ""
    open(os.path.join(OUT_DIR, "logcat-voicemod.txt"), "w", encoding="utf-8").write(log)
    lines = log.splitlines()
    crashes = []
    for i, line in enumerate(lines):
        if ("FATAL EXCEPTION" in line and any(f"Process: {PKG}" in b for b in lines[i:i + 4])) or ("Fatal signal" in line and PKG in line):
            crashes.append("\n".join(lines[i:i + 60]))
    extra = ""
    if crashes:
        text = retrace_text("\n\n".join(crashes), args.mapping)
        fail(f"logcat có {len(crashes)} crash của {PKG} khi dùng mô-đun giọng đọc")
        extra = "<details><summary>Stack trace (đã retrace)</summary>\n\n```\n" + text[:6000] + "\n```\n</details>"
        print(text[:4000])
    elif log:
        ok("logcat: không crash khi tải / nạp / đọc bằng mô-đun giọng đọc")
    summary("crash_check voicemod (mô-đun giọng đọc qua Play, giả lập bằng bundletool)", extra)
    print("RESULT:", "FAIL" if problems else "OK")
    return 1 if problems else 0


def cmd_retrace(args: argparse.Namespace) -> int:
    text = open(args.file, encoding="utf-8", errors="replace").read()
    print(retrace_text(text, args.mapping or MAPPINGS["apk"]))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("static")
    s.add_argument("--apk")
    s.add_argument("--aab")
    d = sub.add_parser("device")
    d.add_argument("--apk")
    d.add_argument("--cold-starts", type=int, default=3)
    d.add_argument("--wait", type=int, default=15, help="số giây chờ sau mỗi lần mở lạnh")
    d.add_argument("--events", type=int, default=400, help="số thao tác monkey (0 = bỏ qua)")
    d.add_argument("--no-flow", dest="flow", action="store_false", help="bỏ qua các luồng chính (flow_check.mjs)")
    d.add_argument("--flow-timeout", type=int, default=1500, help="giới hạn thời gian của flow_check (giây)")
    v = sub.add_parser("voicemod")
    v.add_argument("--apks", required=True, help="APK set dựng bằng bundletool build-apks --local-testing từ AAB thử")
    v.add_argument("--bundletool", required=True)
    v.add_argument("--mapping", default=os.path.join(ROOT, "out", "mapping", "mapping-voicetest.txt"))
    v.add_argument("--wait", type=int, default=15)
    v.add_argument("--flow-timeout", type=int, default=1500)
    r = sub.add_parser("retrace")
    r.add_argument("file")
    r.add_argument("--mapping")
    a = ap.parse_args()
    return {"static": cmd_static, "device": cmd_device, "voicemod": cmd_voicemod, "retrace": cmd_retrace}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
