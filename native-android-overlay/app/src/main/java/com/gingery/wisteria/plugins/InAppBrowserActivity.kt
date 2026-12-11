package com.gingery.wisteria.plugins

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AlertDialog
import androidx.webkit.ScriptHandler
import androidx.webkit.UserAgentMetadata
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * In-app browser host. Built programmatically (no layout XML) and
 * declared as singleTask in the manifest so the user can switch out and
 * back without losing WebView state — solves the "CC tunnel reconnects
 * every time I switch apps" problem.
 *
 * Capabilities:
 *   - persistent cookies (CookieManager default store)
 *   - JavaScript + DOM storage on
 *   - custom UA (intent extra "ua")
 *   - toolbar mode cycle: 手 (phone) → 网页 (desktop identity, phone
 *     layout width) → PC (desktop identity, whole page shrunk to fit)
 *   - auto-inject scripts (intent extra "autoInjects": JSON list of
 *     {pattern, code}) — applied in onPageFinished when current URL
 *     contains pattern
 *   - manual inject via toolbar button: list of saved bookmarklets +
 *     free-form JS pad
 *
 * Hands off the heavy UI to native Android views so it feels like a
 * native browser, not a web overlay.
 */
class InAppBrowserActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var urlBar: EditText
    private lateinit var progressBar: ProgressBar
    private var autoInjects: JSONArray = JSONArray()
    private var savedScripts: JSONArray = JSONArray()
    /** 用户 / 调用方传过来的初始 UA. 切到网页 / PC 时记着, 切回手机
     *  态可以还原. null = 用 WebView 自带的默认手机 UA. */
    private var defaultUa: String? = null

    /** 手 = 手机站. 网页 = 电脑身份 + 手机宽度, 躲开强制下 App.
     *  PC = 电脑身份 + 整页缩小. 按钮上的字是当前态. */
    private enum class BrowserMode { PHONE, WEB, DESKTOP }
    private var mode: BrowserMode = BrowserMode.PHONE
    private lateinit var modeBtn: TextView
    /** 网页 / PC 在 document start 注入的脚本. 切回手机时卸掉,
     *  从下一次加载起不再跑. */
    private var documentStartHandler: ScriptHandler? = null
    /** 第一次离开手机态之前抓一份系统原本的 client hints, 切回来原样放回. */
    private var phoneMetadata: UserAgentMetadata? = null
    private var phoneMetadataCaptured = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        // Status-bar / nav-bar light theme so toolbar text is readable.
        window.statusBarColor = Color.parseColor("#f5eef8")

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        root.addView(buildToolbar())
        root.addView(buildProgress())
        root.addView(buildWebView())

        setContentView(root)

        // Parse intent extras.
        val initialUrl = intent.getStringExtra("url") ?: "about:blank"
        intent.getStringExtra("ua")?.let {
            webView.settings.userAgentString = it
            defaultUa = it
        }
        intent.getStringExtra("autoInjects")?.let {
            try { autoInjects = JSONArray(it) } catch (_: JSONException) {}
        }
        intent.getStringExtra("savedScripts")?.let {
            try { savedScripts = JSONArray(it) } catch (_: JSONException) {}
        }

        urlBar.setText(initialUrl)
        webView.loadUrl(initialUrl)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // singleTask: a second open() while we're already running. Replace
        // the WebView's URL but keep the Activity alive (preserves cookies +
        // back/forward stack semantics within session).
        intent.getStringExtra("url")?.let {
            urlBar.setText(it)
            webView.loadUrl(it)
        }
        intent.getStringExtra("autoInjects")?.let { s ->
            try { autoInjects = JSONArray(s) } catch (_: JSONException) {}
        }
        intent.getStringExtra("savedScripts")?.let { s ->
            try { savedScripts = JSONArray(s) } catch (_: JSONException) {}
        }
    }

    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    private fun buildToolbar(): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#f5eef8"))
            setPadding(dp(6), dp(6), dp(6), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        row.addView(iconBtn("‹") { if (webView.canGoBack()) webView.goBack() })
        row.addView(iconBtn("›") { if (webView.canGoForward()) webView.goForward() })
        row.addView(iconBtn("↻") { webView.reload() })

        urlBar = EditText(this).apply {
            inputType = InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_CLASS_TEXT
            imeOptions = EditorInfo.IME_ACTION_GO
            setSingleLine()
            setBackgroundColor(Color.parseColor("#ffffff"))
            setPadding(dp(10), dp(6), dp(10), dp(6))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTextColor(Color.parseColor("#4a4458"))
            layoutParams = LinearLayout.LayoutParams(
                0,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                1f,
            ).apply {
                leftMargin = dp(4); rightMargin = dp(4)
            }
            setOnEditorActionListener { _, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_GO ||
                    actionId == EditorInfo.IME_ACTION_DONE
                ) {
                    val raw = text.toString().trim()
                    val url = if (raw.startsWith("http")) raw else "https://$raw"
                    webView.loadUrl(url)
                    clearFocus()
                    true
                } else false
            }
        }
        row.addView(urlBar)

        // 当前模式. 点一下按 手 → 网页 → PC 循环. 字是现在的态,
        // 不是「点了会去哪」.
        modeBtn = TextView(this).apply {
            text = "手"
            contentDescription = "手机版，点一下换到网页版"
            gravity = Gravity.CENTER
            setSingleLine()
            setTextColor(Color.parseColor("#6f5990"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setPadding(dp(8), dp(4), dp(8), dp(4))
            isClickable = true
            isFocusable = true
            setOnClickListener { cycleMode() }
        }
        row.addView(modeBtn)
        row.addView(iconBtn("</>") { showInjectMenu() })
        row.addView(iconBtn("✕") { finish() })
        return row
    }

    private fun buildProgress(): View {
        progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = false
            max = 100
            progress = 0
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(2),
            )
        }
        return progressBar
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildWebView(): View {
        val container = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
        }
        webView = WebView(this).apply web@ {
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                cacheMode = WebSettings.LOAD_DEFAULT
                loadWithOverviewMode = true
                useWideViewPort = true
                @Suppress("DEPRECATION")
                builtInZoomControls = true
                displayZoomControls = false
                allowFileAccess = false
                allowContentAccess = false
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            }
            CookieManager.getInstance().apply {
                setAcceptCookie(true)
                setAcceptThirdPartyCookies(this@web, true)
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?,
                ): Boolean = handleUrl(view, request)
                override fun onPageStarted(
                    view: WebView?, url: String?, favicon: android.graphics.Bitmap?
                ) {
                    urlBar.setText(url ?: "")
                    progressBar.visibility = View.VISIBLE
                    applyPageSpoof(view)
                }
                override fun onPageFinished(view: WebView?, url: String?) {
                    progressBar.visibility = View.GONE
                    applyPageSpoof(view)
                    if (url != null) applyAutoInjects(url)
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onProgressChanged(view: WebView?, newProgress: Int) {
                    progressBar.progress = newProgress
                }
                override fun onReceivedTitle(view: WebView?, title: String?) {
                    title?.let { this@InAppBrowserActivity.title = it }
                }
            }
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }
        container.addView(webView)
        return container
    }

    private fun applyAutoInjects(url: String) {
        for (i in 0 until autoInjects.length()) {
            val rule = autoInjects.optJSONObject(i) ?: continue
            val pattern = rule.optString("pattern")
            if (pattern.isNotEmpty() && url.contains(pattern, ignoreCase = true)) {
                val code = rule.optString("code")
                if (code.isNotEmpty()) webView.evaluateJavascript(code, null)
            }
        }
    }

    private fun showInjectMenu() {
        if (savedScripts.length() == 0) {
            showInjectDialog(null)
            return
        }
        val names = arrayOfNulls<String>(savedScripts.length() + 1)
        for (i in 0 until savedScripts.length()) {
            names[i] = savedScripts.optJSONObject(i)?.optString("name") ?: "(无名)"
        }
        names[names.size - 1] = "… 自定义 JS"
        AlertDialog.Builder(this)
            .setTitle("注入脚本")
            .setItems(names) { _, which ->
                if (which == names.size - 1) {
                    showInjectDialog(null)
                } else {
                    val code = savedScripts.optJSONObject(which)?.optString("code") ?: ""
                    runScript(code)
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun showInjectDialog(prefill: String?) {
        val edit = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            minLines = 4
            maxLines = 12
            hint = "粘贴 JS / bookmarklet …"
            setText(prefill ?: "")
        }
        val padded = FrameLayout(this).apply {
            setPadding(dp(16), dp(8), dp(16), dp(8))
            addView(edit)
        }
        AlertDialog.Builder(this)
            .setTitle("自定义 JS")
            .setView(padded)
            .setPositiveButton("跑") { _, _ ->
                runScript(edit.text.toString())
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun runScript(raw: String) {
        var code = raw.trim()
        if (code.isEmpty()) return
        // Bookmarklets typically start with javascript: — strip that.
        if (code.startsWith("javascript:", ignoreCase = true)) {
            code = code.substring("javascript:".length)
        }
        webView.evaluateJavascript(code) { result ->
            val msg = if (result == null || result == "null") "✓ 注入完成"
                      else "✓ 返回: ${result.take(60)}"
            Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
        }
    }

    /** PC / 网页 共用的桌面 UA — Chrome 120 on Linux x86_64. 站点用
     *  UA 嗅探判断是不是手机时, 这串不含 Mobile / Android. */
    private val desktopUserAgent: String =
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

    /** 手 → 网页 → PC → 手. 每次都改 UA / 视口再 reload, 站点才会
     *  按新身份重新吐页面. */
    private fun cycleMode() {
        mode = when (mode) {
            BrowserMode.PHONE -> BrowserMode.WEB
            BrowserMode.WEB -> BrowserMode.DESKTOP
            BrowserMode.DESKTOP -> BrowserMode.PHONE
        }
        applyMode()
    }

    private fun applyMode() {
        val s = webView.settings
        when (mode) {
            BrowserMode.PHONE -> {
                // null = WebView 回到内置默认手机 UA. 调用方传了自定义
                // UA 的话还原那一串.
                s.userAgentString = defaultUa
                s.useWideViewPort = true
                s.loadWithOverviewMode = true
                webView.setInitialScale(0)
                applyClientHints(desktop = false)
                installDocumentStart(null)
                modeBtn.text = "手"
                modeBtn.contentDescription = "手机版，点一下换到网页版"
                toast("手机版")
            }
            BrowserMode.WEB -> {
                // 身份是电脑: HTTP UA + client hints 都不带 Mobile.
                // 排版宽度锁在 WebView 自己的 CSS 像素 (手机屏), 不走
                // overview 缩小, 字保持正常大小. 站点若靠 UA 把你赶到
                // 「下载 App」, 这里拿到的是网页版.
                s.userAgentString = desktopUserAgent
                s.useWideViewPort = false
                s.loadWithOverviewMode = false
                webView.setInitialScale(100)
                applyClientHints(desktop = true)
                installDocumentStart(documentStartJs(lockViewport = true))
                modeBtn.text = "网页"
                modeBtn.contentDescription = "网页版，点一下换到桌面缩小"
                toast("网页版：手机尺寸，站点看成电脑")
            }
            BrowserMode.DESKTOP -> {
                s.userAgentString = desktopUserAgent
                s.useWideViewPort = true
                s.loadWithOverviewMode = true
                // 0 = 交给 overview 自己算缩放, 把宽页面缩进屏幕.
                // 不要传 1: setInitialScale 的单位是百分比, 1 是 1%.
                webView.setInitialScale(0)
                applyClientHints(desktop = true)
                installDocumentStart(documentStartJs(lockViewport = false))
                modeBtn.text = "PC"
                modeBtn.contentDescription = "桌面版，点一下换回手机版"
                toast("桌面版：整页缩小")
            }
        }
        webView.reload()
    }

    /** 网页 / PC 不跟自定义 scheme 走 (intent://, 某 App 的私有
     *  scheme). 那些跳转就是「打开 App」. http(s) 照常打开. intent
     *  里若带了 browser_fallback_url, 留在那个网页. */
    private fun handleUrl(view: WebView?, request: WebResourceRequest?): Boolean {
        if (request == null || mode == BrowserMode.PHONE) return false
        val uri = request.url ?: return false
        val scheme = uri.scheme ?: return false
        if (scheme.equals("http", true) ||
            scheme.equals("https", true) ||
            scheme.equals("about", true) ||
            scheme.equals("blob", true) ||
            scheme.equals("data", true) ||
            scheme.equals("javascript", true)
        ) {
            return false
        }
        val fallback = browserFallbackUrl(uri)
        if (fallback != null && request.isForMainFrame) {
            view?.loadUrl(fallback)
            return true
        }
        if (request.isForMainFrame) toastSchemeBlocked()
        return true
    }

    private var lastSchemeToastAt = 0L

    private fun toastSchemeBlocked() {
        val now = System.currentTimeMillis()
        if (now - lastSchemeToastAt < 2000) return
        lastSchemeToastAt = now
        toast("留在网页里了")
    }

    /** intent:#Intent;...;S.browser_fallback_url=https%3A%2F%2F...;end */
    private fun browserFallbackUrl(uri: Uri): String? {
        val frag = uri.fragment ?: return null
        val keys = arrayOf("S.browser_fallback_url=", "browser_fallback_url=")
        for (key in keys) {
            val idx = frag.indexOf(key)
            if (idx < 0) continue
            val rest = frag.substring(idx + key.length)
            val semi = rest.indexOf(';')
            val raw = if (semi < 0) rest else rest.substring(0, semi)
            val decoded = Uri.decode(raw)
            if (decoded.startsWith("https://") || decoded.startsWith("http://")) {
                return decoded
            }
        }
        return null
    }

    private fun applyClientHints(desktop: Boolean) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) return
        try {
            if (!phoneMetadataCaptured) {
                phoneMetadata = UserAgentMetadata.Builder(
                    WebSettingsCompat.getUserAgentMetadata(webView.settings),
                ).build()
                phoneMetadataCaptured = true
            }
            val metadata = if (desktop) desktopMetadata() else phoneMetadata ?: return
            WebSettingsCompat.setUserAgentMetadata(webView.settings, metadata)
        } catch (_: Throwable) {
            // 老 WebView 没有 metadata API. UA 字符串仍然生效.
        }
    }

    private fun desktopMetadata(): UserAgentMetadata {
        fun brand(name: String, major: String, full: String): UserAgentMetadata.BrandVersion =
            UserAgentMetadata.BrandVersion.Builder()
                .setBrand(name)
                .setMajorVersion(major)
                .setFullVersion(full)
                .build()
        return UserAgentMetadata.Builder()
            .setMobile(false)
            .setPlatform("Linux")
            .setPlatformVersion("6.5.0")
            .setArchitecture("x86")
            .setModel("")
            .setBitness(64)
            .setWow64(false)
            .setFullVersion("120.0.0.0")
            .setBrandVersionList(
                arrayListOf(
                    brand("Chromium", "120", "120.0.0.0"),
                    brand("Google Chrome", "120", "120.0.0.0"),
                    brand("Not_A Brand", "24", "24.0.0.0"),
                ),
            )
            .build()
    }

    /** document-start 跑在隔离世界, 改不了页面的 navigator. 所以这里
     *  插一个 <script> 进主世界 (CSP 挡了就靠 onPageStarted 的
     *  evaluateJavascript 补). 网页模式另外把 viewport 锁在设备宽度,
     *  避免桌面页自己写 width=1200 把字缩没. */
    private fun installDocumentStart(js: String?) {
        try {
            documentStartHandler?.remove()
        } catch (_: Throwable) {
        }
        documentStartHandler = null
        if (js == null) return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        try {
            documentStartHandler = WebViewCompat.addDocumentStartJavaScript(
                webView,
                js,
                setOf("*"),
            )
        } catch (_: Throwable) {
        }
    }

    private fun documentStartJs(lockViewport: Boolean): String {
        val inject = JSONObject.quote(identityJs())
        val viewport = if (lockViewport) {
            """
            var main = false;
            try { main = window.top === window; } catch (e) { main = false; }
            if (main) { $VIEWPORT_LOCK_JS }
            """.trimIndent()
        } else {
            ""
        }
        return """
            (function(){
              $viewport
              try {
                var s = document.createElement('script');
                s.textContent = $inject;
                (document.documentElement || document.head || document).appendChild(s);
                s.remove();
              } catch (e) {}
            })();
        """.trimIndent()
    }

    /** CSP 挡掉 document-start 插入的脚本时, 主世界补一刀. 网页模式
     *  再锁一次 viewport. */
    private fun applyPageSpoof(view: WebView?) {
        if (view == null || mode == BrowserMode.PHONE) return
        view.evaluateJavascript(identityJs(), null)
        if (mode == BrowserMode.WEB) view.evaluateJavascript(VIEWPORT_LOCK_JS, null)
    }

    /** 主世界身份伪装. 引擎的 UA 字符串已经是桌面 Chrome; 这里补
     *  platform / maxTouchPoints / userAgentData, 给只看这些的前端. */
    private fun identityJs(): String {
        val ua = JSONObject.quote(desktopUserAgent)
        return """
            (function(){
              var ua = $ua;
              function lie(obj, key, value) {
                if (!obj) return;
                try {
                  Object.defineProperty(obj, key, {
                    configurable: true,
                    get: function(){ return value; }
                  });
                } catch (e) {}
              }
              var uad = {
                brands: [
                  {brand:'Chromium', version:'120'},
                  {brand:'Google Chrome', version:'120'},
                  {brand:'Not_A Brand', version:'24'}
                ],
                mobile: false,
                platform: 'Linux',
                toJSON: function(){
                  return {brands:this.brands, mobile:false, platform:'Linux'};
                },
                getHighEntropyValues: function(){
                  return Promise.resolve({
                    architecture:'x86', bitness:'64', model:'',
                    platform:'Linux', platformVersion:'6.5.0',
                    uaFullVersion:'120.0.0.0',
                    fullVersionList:[
                      {brand:'Chromium', version:'120.0.0.0'},
                      {brand:'Google Chrome', version:'120.0.0.0'},
                      {brand:'Not_A Brand', version:'24.0.0.0'}
                    ],
                    mobile:false, wow64:false
                  });
                }
              };
              lie(navigator, 'userAgent', ua);
              lie(navigator, 'appVersion', ua.replace(/^Mozilla\//, ''));
              lie(navigator, 'platform', 'Linux x86_64');
              lie(navigator, 'maxTouchPoints', 0);
              lie(navigator, 'userAgentData', uad);
              lie(Navigator.prototype, 'userAgent', ua);
              lie(Navigator.prototype, 'appVersion', ua.replace(/^Mozilla\//, ''));
              lie(Navigator.prototype, 'platform', 'Linux x86_64');
              lie(Navigator.prototype, 'maxTouchPoints', 0);
              lie(Navigator.prototype, 'userAgentData', uad);
            })();
        """.trimIndent()
    }

    private fun toast(text: String) {
        Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
    }

    companion object {
        /** 把页面 viewport 改成设备宽度, 字按手机尺寸排. 重复设置同一个
         *  content 不会再触发 MutationObserver. */
        private val VIEWPORT_LOCK_JS =
            """
            (function(){
              var content = 'width=device-width, initial-scale=1, minimum-scale=0.25, maximum-scale=5';
              function lock() {
                var root = document.head || document.documentElement;
                if (!root) return;
                var nodes = document.querySelectorAll('meta[name="viewport"]');
                if (!nodes.length) {
                  var m = document.createElement('meta');
                  m.setAttribute('name', 'viewport');
                  m.setAttribute('content', content);
                  root.appendChild(m);
                  return;
                }
                for (var i = 0; i < nodes.length; i++) {
                  if (nodes[i].getAttribute('content') !== content) {
                    nodes[i].setAttribute('content', content);
                  }
                }
              }
              lock();
              try {
                if (!window.__lisseViewportLock && document.documentElement) {
                  new MutationObserver(lock).observe(document.documentElement, {
                    subtree: true, childList: true, attributes: true,
                    attributeFilter: ['content']
                  });
                  window.__lisseViewportLock = true;
                }
              } catch (e) {}
            })();
            """.trimIndent()
    }

    private fun iconBtn(label: String, onClick: () -> Unit): View {
        return TextView(this).apply {
            text = label
            gravity = Gravity.CENTER
            setTextColor(Color.parseColor("#6f5990"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            setPadding(dp(10), dp(4), dp(10), dp(4))
            isClickable = true
            isFocusable = true
            setOnClickListener { onClick() }
        }
    }

    private fun dp(v: Int): Int =
        (v * resources.displayMetrics.density).toInt()
}
