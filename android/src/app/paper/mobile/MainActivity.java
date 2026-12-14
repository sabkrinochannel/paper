package app.paper.mobile;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Paper for Android: the shared web core in a WebView. Files are served from the APK's
 * assets on a private https origin, so IndexedDB, workers and fetch behave as on the web.
 * Plain Java 8, no AndroidX, so it builds without Gradle.
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.paper.local";
    static final String START = "https://" + HOST + "/index.html";
    static final int REQ_FILE = 1;
    static final int REQ_SAVE = 2;

    WebView web;
    ValueCallback<Uri[]> fileCallback;
    byte[] pendingSaveBytes;
    String pendingShared;
    String pendingSharedTitle = "";
    boolean pageReady;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Window w = getWindow();
        w.setStatusBarColor(Color.parseColor("#16233a"));
        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setTextZoom(100);

        web.addJavascriptInterface(new Bridge(), "PaperAndroid");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());

        readShare(getIntent());
        if (state != null) web.restoreState(state);
        else web.loadUrl(START);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        readShare(intent);
        deliverShare();
    }

    void readShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (text == null) return;
        pendingShared = text.toString();
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        pendingSharedTitle = subject == null ? "" : subject;
    }

    void deliverShare() {
        if (!pageReady || pendingShared == null) return;
        String js = "globalThis.paperReceive && globalThis.paperReceive(" + JSONObject.quote(pendingShared) + "," + JSONObject.quote(pendingSharedTitle) + ")";
        pendingShared = null;
        web.evaluateJavascript(js, null);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        if (req == REQ_FILE) {
            if (fileCallback != null) {
                Uri[] picked = null;
                if (result == RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        picked = new Uri[data.getClipData().getItemCount()];
                        for (int k = 0; k < picked.length; k++) picked[k] = data.getClipData().getItemAt(k).getUri();
                    } else if (data.getData() != null) {
                        picked = new Uri[] { data.getData() };
                    }
                }
                fileCallback.onReceiveValue(picked);
                fileCallback = null;
            }
            return;
        }
        if (req == REQ_SAVE) {
            byte[] bytes = pendingSaveBytes;
            pendingSaveBytes = null;
            if (result != RESULT_OK || data == null || data.getData() == null || bytes == null) return;
            OutputStream os = null;
            try {
                os = getContentResolver().openOutputStream(data.getData());
                os.write(bytes);
                toast("Saved");
            } catch (IOException e) {
                toast("Could not save the file");
            } finally {
                if (os != null) try { os.close(); } catch (IOException ignored) { }
            }
            return;
        }
        super.onActivityResult(req, result, data);
    }

    void toast(String msg) { Toast.makeText(this, msg, Toast.LENGTH_SHORT).show(); }

    /** Methods the web core calls as globalThis.PaperAndroid.*; they run off the UI thread. */
    class Bridge {
        @JavascriptInterface
        public void saveText(final String name, final String text) {
            byte[] b;
            try { b = text.getBytes("UTF-8"); } catch (IOException e) { return; }
            save(name, name.endsWith(".json") ? "application/json" : "text/plain", b);
        }

        /** Binary files (DOCX, PDF) arrive base64-encoded from the web core. */
        @JavascriptInterface
        public void saveBase64(final String name, final String mime, final String b64) {
            byte[] b;
            try { b = Base64.decode(b64, Base64.DEFAULT); } catch (IllegalArgumentException e) { toast("Could not prepare the file"); return; }
            save(name, mime == null || mime.isEmpty() ? "application/octet-stream" : mime, b);
        }

        void save(final String name, final String mime, final byte[] bytes) {
            runOnUiThread(new Runnable() { public void run() {
                pendingSaveBytes = bytes;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(mime);
                i.putExtra(Intent.EXTRA_TITLE, name);
                try { startActivityForResult(i, REQ_SAVE); }
                catch (ActivityNotFoundException e) { pendingSaveBytes = null; toast("No app can save files on this device"); }
            }});
        }

        @JavascriptInterface
        public void print(final String title) {
            runOnUiThread(new Runnable() { public void run() {
                PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                String job = (title == null || title.isEmpty()) ? "Paper report" : title;
                pm.print(job, web.createPrintDocumentAdapter(job), new PrintAttributes.Builder().build());
            }});
        }
    }

    class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!"https".equals(u.getScheme()) || !HOST.equals(u.getHost())) return null;
            String path = u.getPath();
            if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
            if (path.contains("..")) return notFound();
            try {
                AssetManager am = getAssets();
                InputStream in = am.open("www" + path);
                WebResourceResponse r = new WebResourceResponse(mime(path), mime(path).startsWith("text") || path.endsWith(".js") ? "utf-8" : null, in);
                Map<String, String> h = new HashMap<String, String>();
                h.put("Cache-Control", "no-cache");
                r.setResponseHeaders(h);
                return r;
            } catch (IOException e) {
                return notFound();
            }
        }

        WebResourceResponse notFound() {
            WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", null);
            r.setStatusCodeAndReasonPhrase(404, "Not Found");
            return r;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            Uri u = Uri.parse(url);
            if (HOST.equals(u.getHost())) return false;
            try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            pageReady = true;
            deliverShare();
        }
    }

    class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = cb;
            // createIntent() keeps only the first accept type, so ask for all the formats Paper reads.
            Intent i = new Intent(Intent.ACTION_GET_CONTENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            i.putExtra(Intent.EXTRA_MIME_TYPES, new String[] {
                "text/plain", "text/markdown", "application/pdf", "application/json",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try { startActivityForResult(Intent.createChooser(i, "Choose a document"), REQ_FILE); }
            catch (ActivityNotFoundException e) { fileCallback = null; return false; }
            return true;
        }
    }

    static String mime(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }
}
