package com.stockpaper.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * A thin native shell. The screens are HTML/JS, bundled in assets/ and replaced
 * by newer downloaded copies when an update is published. This class also fetches
 * market data from Yahoo Finance. No broker, no real money.
 */
public class MainActivity extends Activity {
    private WebView web;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private final Handler main = new Handler(Looper.getMainLooper());
    private SharedPreferences prefs;
    private File webDir;          // downloaded screens live here
    private JSONObject remote;    // the latest update manifest, once fetched

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("updates", MODE_PRIVATE);
        webDir = new File(getFilesDir(), "web");
        // A newer APK carries newer bundled screens: drop older downloads.
        if (downloadedWebVersion() <= bundledWebVersion()) clearDownloadedWeb();

        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", path -> {
                    File f = new File(webDir, path);
                    try {
                        if (downloadedWebVersion() > bundledWebVersion() && f.isFile()
                                && f.getCanonicalPath().startsWith(webDir.getCanonicalPath())) {
                            return new WebResourceResponse(mime(path), null, new FileInputStream(f));
                        }
                    } catch (IOException ignored) { }
                    try {
                        return new WebResourceResponse(mime(path), null, getAssets().open(path));
                    } catch (IOException e) {
                        return null;
                    }
                })
                .build();
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if ("appassets.androidplatform.net".equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "Native");
        web.loadUrl("https://appassets.androidplatform.net/assets/index.html");
        checkForUpdates(false);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.onBack && window.onBack()", value -> {
            if (!"true".equals(value)) MainActivity.super.onBackPressed();
        });
    }

    @Override
    protected void onDestroy() {
        pool.shutdownNow();
        super.onDestroy();
    }

    /* ---------------- Updates ---------------- */

    private int bundledWebVersion() {
        try { return Integer.parseInt(readAll(getAssets().open("web-version.txt")).trim()); }
        catch (Exception e) { return 0; }
    }

    private int downloadedWebVersion() { return prefs.getInt("webVersion", 0); }

    private void clearDownloadedWeb() {
        deleteTree(webDir);
        prefs.edit().putInt("webVersion", 0).apply();
    }

    /** Fetch manifest.json; download newer screens; tell the page what is available. */
    private void checkForUpdates(final boolean manual) {
        if (BuildConfig.UPDATE_BASE.isEmpty()) {
            if (manual) js("window.onUpdateStatus && window.onUpdateStatus(" + JSONObject.quote("Updates are not set up yet") + ")");
            return;
        }
        pool.execute(() -> {
            try {
                JSONObject m = new JSONObject(httpText(BuildConfig.UPDATE_BASE + "manifest.json?t=" + System.currentTimeMillis()));
                remote = m;
                int wv = m.optInt("webVersion", 0);
                int minNative = m.optInt("minNativeVersion", 0);
                int current = Math.max(downloadedWebVersion(), bundledWebVersion());
                boolean webUpdated = false;
                if (wv > current && BuildConfig.VERSION_CODE >= minNative) {
                    File tmp = new File(getFilesDir(), "web-tmp");
                    deleteTree(tmp);
                    tmp.mkdirs();
                    JSONArray files = m.getJSONArray("files");
                    for (int i = 0; i < files.length(); i++) {
                        String name = files.getString(i);
                        if (name.contains("..") || name.startsWith("/")) throw new IOException("Bad file name " + name);
                        File out = new File(tmp, name);
                        out.getParentFile().mkdirs();
                        download(BuildConfig.UPDATE_BASE + "web/" + name + "?v=" + wv, out);
                    }
                    deleteTree(webDir);
                    if (!tmp.renameTo(webDir)) throw new IOException("Could not install update");
                    prefs.edit().putInt("webVersion", wv).apply();
                    webUpdated = true;
                }
                JSONObject st = new JSONObject();
                st.put("webUpdated", webUpdated);
                st.put("notes", m.optString("notes", ""));
                st.put("apkAvailable", m.optInt("apkVersionCode", 0) > BuildConfig.VERSION_CODE);
                st.put("apkVersionName", m.optString("apkVersionName", ""));
                st.put("manual", manual);
                js("window.onUpdates && window.onUpdates(" + st + ")");
            } catch (Exception e) {
                if (manual) js("window.onUpdateStatus && window.onUpdateStatus(" + JSONObject.quote("Could not check for updates: " + e.getMessage()) + ")");
            }
        });
    }

    /** Download the newer APK and hand it to Android's installer. */
    private void installApk() {
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            js("window.onUpdateStatus && window.onUpdateStatus(" + JSONObject.quote("Allow this app to install updates, then tap Update again") + ")");
            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            return;
        }
        if (remote == null) return;
        pool.execute(() -> {
            try {
                js("window.onUpdateStatus && window.onUpdateStatus(" + JSONObject.quote("Downloading update...") + ")");
                File dir = new File(getCacheDir(), "updates");
                dir.mkdirs();
                File apk = new File(dir, "StockPaper.apk");
                download(BuildConfig.UPDATE_BASE + remote.getString("apkFile") + "?v=" + remote.optInt("apkVersionCode"), apk);
                Uri uri = FileProvider.getUriForFile(this, "com.stockpaper.app.files", apk);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                main.post(() -> startActivity(i));
            } catch (Exception e) {
                js("window.onUpdateStatus && window.onUpdateStatus(" + JSONObject.quote("Update download failed: " + e.getMessage()) + ")");
            }
        });
    }

    /* ---------------- Bridge for the page ---------------- */

    class Bridge {
        /** Fetch a Yahoo Finance URL in the background; result goes to window.__native(id, ok, body). */
        @JavascriptInterface
        public void get(final String id, final String url) {
            pool.execute(() -> {
                boolean ok = false;
                String body;
                try {
                    String host = Uri.parse(url).getHost();
                    if (host == null || !host.endsWith(".finance.yahoo.com")) {
                        throw new IllegalArgumentException("Blocked host: " + host);
                    }
                    HttpURLConnection c = open(url);
                    c.setRequestProperty("Accept", "application/json");
                    int code = c.getResponseCode();
                    InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream();
                    body = in == null ? "" : readAll(in);
                    ok = code < 400;
                    if (!ok) body = "HTTP " + code;
                } catch (Exception e) {
                    body = e.getMessage() == null ? e.toString() : e.getMessage();
                }
                js("window.__native(" + JSONObject.quote(id) + "," + ok + "," + JSONObject.quote(body) + ")");
            });
        }

        @JavascriptInterface
        public String appInfo() {
            try {
                JSONObject o = new JSONObject();
                o.put("versionName", BuildConfig.VERSION_NAME);
                o.put("versionCode", BuildConfig.VERSION_CODE);
                o.put("webVersion", Math.max(downloadedWebVersion(), bundledWebVersion()));
                o.put("updatesOn", !BuildConfig.UPDATE_BASE.isEmpty());
                return o.toString();
            } catch (Exception e) { return "{}"; }
        }

        @JavascriptInterface
        public void checkUpdates() { main.post(() -> checkForUpdates(true)); }

        @JavascriptInterface
        public void reload() { main.post(() -> web.reload()); }

        @JavascriptInterface
        public void installUpdate() { main.post(MainActivity.this::installApk); }
    }

    /* ---------------- Helpers ---------------- */

    private void js(String code) { main.post(() -> web.evaluateJavascript(code, null)); }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10000);
        c.setReadTimeout(30000);
        c.setUseCaches(false);
        c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) StockPaper/" + BuildConfig.VERSION_NAME);
        return c;
    }

    private static String httpText(String url) throws IOException {
        HttpURLConnection c = open(url);
        if (c.getResponseCode() >= 400) throw new IOException("HTTP " + c.getResponseCode());
        return readAll(c.getInputStream());
    }

    private static void download(String url, File out) throws IOException {
        HttpURLConnection c = open(url);
        if (c.getResponseCode() >= 400) throw new IOException("HTTP " + c.getResponseCode() + " for " + url);
        try (InputStream in = c.getInputStream(); FileOutputStream fo = new FileOutputStream(out)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) fo.write(buf, 0, n);
        }
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        return out.toString(StandardCharsets.UTF_8.name());
    }

    private static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    private static String mime(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".js")) return "application/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".svg")) return "image/svg+xml";
        return "text/plain";
    }
}
