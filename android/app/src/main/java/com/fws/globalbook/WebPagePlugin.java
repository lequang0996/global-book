package com.fws.globalbook;

import android.annotation.SuppressLint;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.net.URLEncoder;
import java.util.ArrayDeque;
import java.util.Iterator;
import org.json.JSONObject;

/**
 * Đọc trang web bằng một WebView thật (dùng cho trang có lớp kiểm tra Cloudflare, vd. 69shuba).
 * WebView chạy ngầm (vẫn được vẽ thật nhưng gần như trong suốt và không nhận chạm), nên phần kiểm tra tự động của
 * Cloudflare chạy như trình duyệt bình thường và tự qua mà người dùng không thấy gì. Trang tải xong và có phần tử
 * {@code ready} (CSS) thì trả về HTML.
 * Nếu bước kiểm tra vẫn chưa qua sau {@link #SILENT_MS} (nghĩa là site đòi người thật bấm), WebView được HIỆN toàn màn hình
 * để NGƯỜI DÙNG tự xác minh; app không tự nhấp hay giả lập chạm gì. Xác minh xong (trang có {@code ready}) thì tự ẩn và trả HTML.
 * Bấm Đóng / Back: trả HTML hiện có với closed=true. Mỗi lần một trang; yêu cầu sau xếp hàng, việc nền (background) xếp sau
 * trang người dùng đang chờ. Cookie giữ trong CookieManager.
 */
@CapacitorPlugin(name = "WebPage")
public class WebPagePlugin extends Plugin {

    private static final String CHECK =
        "(function(R){if(window.__gbOld)return JSON.stringify({cf:false,done:false,url:location.href,html:''});" +
        // trang chờ của Cloudflare ("Just a moment…") không bao giờ là trang xong, kể cả khi có phần tử khớp ready (vd. img)
        "var gate=/just a moment|请稍候|請稍候|attention required/i.test(document.title);" +
        "var cf=gate||" +
        "!!document.querySelector('#challenge-form,#challenge-running,#cf-challenge-running,.cf-turnstile,#cfts," +
        "iframe[src*=\"challenges.cloudflare.com\"],input[name=\"cf-turnstile-response\"]');" +
        // trang còn khung xác minh (Turnstile) thì chưa xong, kể cả khi có phần tử khớp ready
        "var done=document.readyState!=='loading'&&!cf&&(R?!!document.querySelector(R):true);" +
        "return JSON.stringify({cf:cf,done:done,url:location.href,html:done?document.documentElement.outerHTML:''});})(%s)";

    /** Gắn lên tài liệu đang hiện trước khi nạp trang mới; tài liệu mới có window mới nên không còn dấu này. */
    private static final String OLD_MARK = "window.__gbOld=1;0";

    /** Thời gian chờ ngầm cho phần kiểm tra tự động của Cloudflare trước khi nhờ người dùng xác minh. */
    private static final long SILENT_MS = 8000;
    /** Việc chạy nền chờ lâu hơn: lớp kiểm tra tự động của Cloudflare đôi khi cần hơn 8 giây mới tự qua. */
    private static final long SILENT_BG_MS = 15000;

    /** Tên miền chính của trang đang tải (vd. twkan.com); chỉ tải tài nguyên của trang này và của Cloudflare. */
    private volatile String siteDomain = "";
    /** Tên miền bên thứ ba được phép tải thêm cho việc hiện tại (vd. CDN chứa jQuery mà bước xác minh của trang cần). */
    private volatile String[] allowHosts = new String[0];

    /** Hai nhãn cuối của tên máy (m.twkan.com -> twkan.com). */
    private static String baseDomain(String host) {
        if (host == null) return "";
        String[] p = host.toLowerCase().split("\\.");
        return p.length <= 2 ? host.toLowerCase() : p[p.length - 2] + "." + p[p.length - 1];
    }

    /** Lớp chứa WebView chạy ngầm: không nhận chạm để các nút phía dưới của app vẫn bấm được bình thường. */
    private static class PassThrough extends FrameLayout {
        PassThrough(android.content.Context c) {
            super(c);
        }

        @Override
        public boolean dispatchTouchEvent(android.view.MotionEvent ev) {
            return false;
        }
    }

    /** Kết quả trả về cho người gọi (lời gọi từ JS, hoặc bộ chạy script của code Android: {@link ScriptEngine}). */
    public interface Reply {
        void ok(JSObject ret);

        void err(String msg);
    }

    /** Plugin đang gắn với Activity (null khi app chưa mở / Activity đã huỷ): bộ chạy script dùng để mở trang bằng WebView. */
    private static volatile WebPagePlugin active;

    @Override
    public void load() {
        active = this;
    }

    /**
     * Bộ chạy script (tải chương, duyệt trang bằng QuickJS) mở một trang bằng WebView. Không có giao diện (app chưa mở / đã đóng)
     * thì báo NO_UI: trang có lớp kiểm tra chỉ đọc được khi app đang mở.
     */
    public static void loadFor(JSObject opts, Reply reply) {
        WebPagePlugin p = active;
        if (p == null || p.getActivity() == null) {
            reply.err("NO_UI");
            return;
        }
        p.enqueue(opts, reply);
    }

    public static void cancelGroup(String group) {
        WebPagePlugin p = active;
        if (p != null) p.cancelJobs(group);
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ArrayDeque<Job> queue = new ArrayDeque<>();
    private Job current;
    private WebView web;
    private FrameLayout parking; // giữ WebView gắn vào cửa sổ (1x1 px) khi chạy ẩn
    private Dialog dialog;

    @PluginMethod
    public void load(PluginCall call) {
        if (call.getString("url") == null) {
            call.reject("url is required");
            return;
        }
        enqueue(call.getData(), new Reply() {
            @Override
            public void ok(JSObject ret) {
                call.resolve(ret);
            }

            @Override
            public void err(String msg) {
                call.reject(msg);
            }
        });
    }

    private void enqueue(JSObject opts, Reply reply) {
        String url = opts.getString("url");
        main.post(() -> {
            Job job = new Job(opts, reply, url);
            if (job.background) queue.addLast(job);
            else {
                // trang người dùng đang chờ (duyệt nguồn, tìm kiếm, mở truyện, đọc chương) chen lên trước mọi việc nền
                // (tự biên tập, tải chương, phân tích tên chương sau), sau các trang người dùng đã xin trước đó
                java.util.ArrayDeque<Job> rest = new java.util.ArrayDeque<>();
                while (!queue.isEmpty() && queue.peekLast().background) rest.addFirst(queue.pollLast());
                queue.addLast(job);
                queue.addAll(rest);
            }
            next();
        });
    }

    /** Bỏ mọi trang của một nhóm (đang chờ hoặc đang mở): người dùng đã mở truyện khác / tìm từ khoá khác / đóng bảng. */
    @PluginMethod
    public void cancel(PluginCall call) {
        cancelJobs(call.getString("group", ""));
        call.resolve();
    }

    private void cancelJobs(String group) {
        main.post(() -> {
            if (!group.isEmpty()) {
                java.util.Iterator<Job> it = queue.iterator();
                while (it.hasNext()) {
                    Job j = it.next();
                    if (group.equals(j.group)) {
                        it.remove();
                        j.finished = true;
                        j.reply.err("CANCELLED");
                    }
                }
                Job c = current;
                // trang đang hiện cho người dùng xác minh thì để người dùng tự đóng
                if (c != null && !c.finished && !c.shown && group.equals(c.group)) {
                    try {
                        if (web != null) web.stopLoading();
                    } catch (Exception ignored) {
                    }
                    c.fail("CANCELLED");
                }
            }
        });
    }

    private void next() {
        if (current != null || queue.isEmpty()) return;
        current = queue.poll();
        current.start();
    }

    private int dp(float v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getContext().getResources().getDisplayMetrics());
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView webView() {
        if (web != null) return web;
        web = new WebView(getActivity());
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setLoadsImagesAutomatically(false);
        s.setBlockNetworkImage(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return false;
            }

            /** Tiến trình vẽ của WebView bị hệ thống giết (HyperOS khi tắt màn hình): bỏ WebView này, không để app bị tắt theo. */
            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                main.post(() -> {
                    if (web != view) return;
                    Job cur = current;
                    current = null;
                    if (cur != null) cur.fail("CLOSED");
                    try {
                        detach();
                        view.destroy();
                    } catch (Exception ignored) {
                    }
                    web = null;
                    next();
                });
                return true;
            }

            /** Bỏ mọi tài nguyên bên thứ ba (quảng cáo, thống kê…): trang nhẹ hơn, không chạy script quảng cáo và không dựng quảng cáo
             *  động trong WebView ẩn (trên BlueStacks từng làm crash driver đồ hoạ). Trang chính, Cloudflare và các tên miền adapter
             *  cho phép (allow, vd. CDN jQuery của 69shuba cần cho bước xác minh ở trang tìm kiếm) vẫn tải. */
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String host = request.getUrl().getHost();
                String site = siteDomain;
                if (request.isForMainFrame() || host == null || site.isEmpty()) return null;
                String h = host.toLowerCase();
                if (h.equals(site) || h.endsWith("." + site) || h.endsWith("cloudflare.com")) return null;
                for (String a : allowHosts) if (h.equals(a) || h.endsWith("." + a)) return null;
                return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
            }
        });
        park();
        return web;
    }

    /**
     * Gắn WebView vào cửa sổ app với kích thước bằng màn hình, độ mờ ~0 và không nhận chạm: trang dàn trang đúng cỡ điện thoại
     * (khi cần hiện lên cho người dùng xác minh thì hiển thị đúng tỉ lệ), người dùng không thấy và không chạm nhầm vào.
     */
    private void park() {
        detach();
        if (parking == null) {
            parking = new PassThrough(getActivity());
            // KHÔNG dùng INVISIBLE (WebView không vẽ thì bước kiểm tra tự động của Cloudflare dễ bị kẹt) và KHÔNG dời ra xa
            // -100000 px (làm trình giả lập BlueStacks sập khi WebView vẽ): để trên màn hình, độ mờ ~0, không nhận chạm.
            parking.setVisibility(View.INVISIBLE);
            parking.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            ViewGroup root = getActivity().findViewById(android.R.id.content);
            root.addView(parking, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        web.setAlpha(0.01f);
        // WebView ẩn gần như vô hình: vẽ bằng phần mềm, không đụng GPU (trình giả lập BlueStacks sập trong driver đồ hoạ khi
        // WebView ẩn vẽ lúc cửa sổ app đổi trạng thái — xuống nền, về màn hình chính). Hiện lên để xác minh thì dùng lại GPU.
        web.setLayerType(View.LAYER_TYPE_SOFTWARE, null);
        web.setFocusable(false);
        web.setFocusableInTouchMode(false);
        parking.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        parking.setClickable(false);
        parking.setFocusable(false);
    }

    /** Bật vẽ cho WebView ngầm khi có việc đang chạy (và app đang hiện); tắt khi rảnh. */
    private void parkingVisible(boolean on) {
        if (parking != null) parking.setVisibility(on && !paused ? View.VISIBLE : View.INVISIBLE);
    }

    /** App xuống nền: WebView ẩn ngừng vẽ (trang vẫn tải, JS vẫn chạy) để không vẽ lên cửa sổ đang bị huỷ. */
    private volatile boolean paused = false;

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        paused = true;
        main.post(() -> {
            if (parking != null) parking.setVisibility(View.INVISIBLE);
        });
    }

    /**
     * Activity bị huỷ (bấm Back thoát app): huỷ hẳn WebView ẩn. Nếu để nó còn bám vào cửa sổ đã huỷ, trình giả lập BlueStacks
     * sập trong driver đồ hoạ ngay khi thoát app. Các việc đang chờ trả lỗi; lần mở sau tạo WebView mới.
     */
    @Override
    protected void handleOnDestroy() {
        if (active == this) active = null;
        paused = true;
        Job cur = current;
        current = null;
        java.util.List<Job> left = new java.util.ArrayList<>(queue);
        queue.clear();
        if (cur != null) cur.fail("DESTROYED");
        for (Job j : left) j.fail("DESTROYED");
        try {
            if (dialog != null) {
                dialog.setOnCancelListener(null);
                if (dialog.isShowing()) dialog.dismiss();
            }
        } catch (Exception ignored) {
        }
        dialog = null;
        if (web != null) {
            try {
                web.stopLoading();
                detach();
                web.destroy();
            } catch (Exception ignored) {
            }
            web = null;
        }
        if (parking != null && parking.getParent() instanceof ViewGroup) ((ViewGroup) parking.getParent()).removeView(parking);
        parking = null;
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        paused = false;
        main.post(() -> parkingVisible(current != null));
    }

    private void detach() {
        if (web != null && web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
    }

    private void show(String hint, String closeLabel) {
        if (dialog != null) return;
        detach();
        web.getSettings().setLoadsImagesAutomatically(true);
        web.getSettings().setBlockNetworkImage(false);
        web.setAlpha(1f);
        web.setLayerType(View.LAYER_TYPE_NONE, null);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);

        LinearLayout bar = new LinearLayout(getActivity());
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(Color.parseColor("#1F3A6E"));
        bar.setPadding(dp(14), dp(8), dp(8), dp(8));
        TextView tip = new TextView(getActivity());
        tip.setText(hint);
        tip.setTextColor(Color.WHITE);
        tip.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        bar.addView(tip, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        Button close = new Button(getActivity());
        close.setText(closeLabel);
        close.setAllCaps(false);
        close.setTypeface(Typeface.DEFAULT_BOLD);
        close.setOnClickListener(v -> {
            if (current != null) current.closed();
        });
        bar.addView(close, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout root = new LinearLayout(getActivity());
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);
        root.setFitsSystemWindows(true);
        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        web.setVisibility(View.VISIBLE);

        dialog = new Dialog(getActivity(), android.R.style.Theme_DeviceDefault_Light_NoActionBar);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setContentView(root);
        dialog.setCancelable(true);
        dialog.setOnCancelListener(d -> {
            if (current != null) current.closed();
        });
        Window w = dialog.getWindow();
        if (w != null) w.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT);
        dialog.show();
    }

    private void hide() {
        if (dialog == null) return;
        Dialog d = dialog;
        dialog = null;
        d.setOnCancelListener(null);
        try {
            if (d.isShowing()) d.dismiss();
        } catch (Exception ignored) {
        }
        web.getSettings().setLoadsImagesAutomatically(false);
        web.getSettings().setBlockNetworkImage(true);
        park();
    }

    private class Job {
        final JSObject call;
        final Reply reply;
        final String url, ready, hint, closeLabel;
        final int timeout, quiet;
        final boolean background; // việc nền: xếp sau trang người dùng đang chờ
        final String group; // nhóm (detail, search): mở mục khác cùng nhóm thì trang này bị bỏ
        final boolean interactive; // false: việc chạy nền -> gặp trang xác minh thì trả về ngay (challenge=true), không hiện lên
        boolean finished = false, shown = false;
        long startedAt, cfSince = 0;
        String lastUrl = "";

        Job(JSObject call, Reply reply, String url) {
            this.call = call;
            this.reply = reply;
            this.url = url;
            this.ready = call.getString("ready", "");
            this.hint = call.getString("hint", "");
            this.closeLabel = call.getString("close", "Close");
            this.timeout = call.getInteger("timeout", 180000);
            this.quiet = call.getInteger("quietTimeout", 25000);
            this.interactive = call.getBoolean("interactive", true);
            this.background = call.getBoolean("background", false);
            this.group = call.getString("group", "");
        }

        /** Giới hạn cứng phía Java, không phụ thuộc vào callback của evaluateJavascript (callback không về thì hàng đợi kẹt mãi). */
        long hardLimit() {
            return interactive ? timeout + 15000 : quiet + SILENT_BG_MS + 10000;
        }

        void watchdog() {
            if (finished) return;
            if (shown) { // đang hiện cho người dùng xác minh: chờ tới hết thời gian chờ của việc hiện
                if (System.currentTimeMillis() - startedAt < timeout + 15000) {
                    main.postDelayed(this::watchdog, 5000);
                    return;
                }
            }
            android.util.Log.w("WebPage", "watchdog: no answer from page, giving up " + url);
            try {
                if (web != null) web.stopLoading();
            } catch (Exception ignored) {
            }
            fail("TIMEOUT");
        }

        void start() {
            try {
                WebView w = webView();
                siteDomain = baseDomain(android.net.Uri.parse(url).getHost());
                if (dialog == null) parkingVisible(true);
                startedAt = System.currentTimeMillis();
                org.json.JSONArray allow = call.optJSONArray("allow");
                java.util.List<String> hosts = new java.util.ArrayList<>();
                if (allow != null) for (int i = 0; i < allow.length(); i++) hosts.add(allow.optString(i, "").toLowerCase());
                allowHosts = hosts.toArray(new String[0]);
                main.postDelayed(this::watchdog, hardLimit());
                String method = call.getString("method", "GET");
                JSObject form = call.getJSObject("form");
                if ("POST".equalsIgnoreCase(method)) {
                    String cs = call.getString("charset", "UTF-8");
                    StringBuilder body = new StringBuilder();
                    if (form != null) {
                        Iterator<String> keys = form.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            if (body.length() > 0) body.append('&');
                            body.append(URLEncoder.encode(k, cs)).append('=').append(URLEncoder.encode(form.optString(k, ""), cs));
                        }
                    }
                    final byte[] post = body.toString().getBytes("ISO-8859-1");
                    // đánh dấu trang cũ trước khi điều hướng: poll chỉ nhận trang mới (tránh trả HTML của trang trước)
                    final boolean[] went = {false};
                    Runnable go = () -> {
                        if (finished || went[0]) return;
                        went[0] = true;
                        w.postUrl(url, post);
                        main.postDelayed(this::poll, 400);
                    };
                    w.evaluateJavascript(OLD_MARK, v -> go.run());
                    main.postDelayed(go, 2000);
                } else {
                    final boolean[] went = {false};
                    Runnable go = () -> {
                        if (finished || went[0]) return;
                        went[0] = true;
                        w.loadUrl(url);
                        main.postDelayed(this::poll, 400);
                    };
                    w.evaluateJavascript(OLD_MARK, v -> go.run());
                    main.postDelayed(go, 2000);
                }
            } catch (Exception e) {
                fail("WebView: " + e.getMessage());
            }
        }

        void poll() {
            if (finished || web == null) return;
            String arg = ready.isEmpty() ? "''" : JSONObject.quote(ready);
            web.evaluateJavascript(String.format(CHECK, arg), value -> {
                if (finished) return;
                try {
                    JSONObject o = new JSONObject(unquote(value));
                    lastUrl = o.optString("url", lastUrl);
                    if (o.optBoolean("done")) {
                        succeed(o.optString("html"), false);
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (o.optBoolean("cf")) {
                        if (cfSince == 0) cfSince = now;
                        // chờ ngầm để phần kiểm tra tự động của Cloudflare tự qua; vẫn chưa qua -> cần người thật bấm
                        if (!shown && now - cfSince > (interactive ? SILENT_MS : SILENT_BG_MS)) {
                            if (!interactive) {
                                challenge();
                                return;
                            }
                            shown = true;
                            show(hint, closeLabel);
                        }
                    } else cfSince = 0;
                    if (now - startedAt > (shown ? timeout : quiet)) {
                        snapshot(false);
                        return;
                    }
                } catch (Exception e) {
                    // kết quả không đọc được: vẫn tôn trọng thời gian chờ, không lặp mãi
                    if (!shown && System.currentTimeMillis() - startedAt > quiet) {
                        snapshot(false);
                        return;
                    }
                }
                main.postDelayed(this::poll, 500);
            });
        }

        /** Trả HTML hiện có (hết giờ hoặc người dùng bấm Đóng). */
        void snapshot(boolean byUser) {
            if (finished || web == null) return;
            web.evaluateJavascript("window.__gbOld?'':document.documentElement.outerHTML", v -> succeed(unquote(v), byUser));
        }

        void closed() {
            snapshot(true);
        }

        /** Việc chạy nền gặp trang xác minh: trả về ngay, không làm phiền người dùng. */
        void challenge() {
            if (finished) return;
            finished = true;
            JSObject ret = new JSObject();
            ret.put("html", "");
            ret.put("url", lastUrl);
            ret.put("shown", false);
            ret.put("closed", false);
            ret.put("challenge", true);
            reply.ok(ret);
            end();
        }

        void succeed(String html, boolean closedByUser) {
            if (finished) return;
            finished = true;
            JSObject ret = new JSObject();
            ret.put("html", html == null ? "" : html);
            ret.put("url", lastUrl);
            ret.put("shown", shown);
            ret.put("closed", closedByUser);
            reply.ok(ret);
            // người dùng vừa xác minh xong: hàng tải đang nghỉ vì trang này tải tiếp ngay
            if (shown && !closedByUser) {
                try {
                    Downloader.resumeHost(android.net.Uri.parse(url).getHost());
                } catch (Exception ignored) {
                }
            }
            end();
        }

        void fail(String msg) {
            if (finished) return;
            finished = true;
            reply.err(msg);
            end();
        }

        void end() {
            main.post(() -> {
                hide();
                CookieManager.getInstance().flush();
                if (current == Job.this) current = null;
                if (current == null && queue.isEmpty()) {
                    parkingVisible(false);
                    // hết việc: bỏ trang nguồn (script, quảng cáo, hiệu ứng của trang vẫn chạy và vẽ trong nền, trên BlueStacks
                    // làm trình giả lập sập sau vài giây); cookie xác minh vẫn giữ trong CookieManager
                    try {
                        if (web != null) web.loadUrl("about:blank");
                    } catch (Exception ignored) {
                    }
                }
                next();
            });
        }
    }

    /** evaluateJavascript trả về giá trị dạng JSON ("..." cho chuỗi, null cho undefined). */
    private static String unquote(String value) {
        if (value == null || value.equals("null") || value.equals("undefined")) return "";
        try {
            if (value.startsWith("\"")) return new org.json.JSONArray("[" + value + "]").getString(0);
        } catch (Exception ignored) {
        }
        return value;
    }
}