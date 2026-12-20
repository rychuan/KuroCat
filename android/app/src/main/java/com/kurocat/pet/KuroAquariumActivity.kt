package com.kurocat.pet

import android.annotation.SuppressLint
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.util.Locale
import java.util.concurrent.atomic.AtomicLong

/**
 * Full-screen WebGL 3D/2D Aquarium Activity for KuroCat Android v5.2.7.
 * Hosts `https://appassets.androidplatform.net/assets/web/android-aquarium.html` via `WebViewAssetLoader`,
 * bridges `KuroAquariumStore` and `KuroPrefs` fishing state, and live-refreshes when fish are caught.
 */
class KuroAquariumActivity : AppCompatActivity(), KuroPetListener {

    companion object {
        private const val HOST_ORIGIN = "appassets.androidplatform.net"
        private const val AQUARIUM_URL = "https://$HOST_ORIGIN/assets/web/android-aquarium.html"
        private const val SELF_SAVE_DEBOUNCE_MS = 350L
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val ignoreSelfAquariumRefreshUntilMs = AtomicLong(0L)

    private var webView: WebView? = null
    private var pageReady = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0B0E15"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        val wv = createAquariumWebView()
        webView = wv
        root.addView(
            wv,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
        setContentView(root)

        KuroEventBus.register(this)
        wv.loadUrl(AQUARIUM_URL)
    }

    override fun onResume() {
        super.onResume()
        webView?.onResume()
        webView?.resumeTimers()
        if (pageReady) {
            triggerWebRefresh()
        }
    }

    override fun onPause() {
        webView?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        KuroEventBus.unregister(this)
        webView?.let { wv ->
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.removeJavascriptInterface("KuroAquariumAndroid")
            wv.stopLoading()
            wv.destroy()
        }
        webView = null
        pageReady = false
        super.onDestroy()
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Suppress("DEPRECATION")
    private fun createAquariumWebView(): WebView {
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler("/plaza/", KuroWardrobeStore.createPathHandler(this))
            .build()

        return WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0B0E15"))
            overScrollMode = WebView.OVER_SCROLL_NEVER
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                allowFileAccessFromFileURLs = false
                allowUniversalAccessFromFileURLs = false
                javaScriptCanOpenWindowsAutomatically = false
                setSupportMultipleWindows(false)
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                cacheMode = WebSettings.LOAD_DEFAULT
            }
            addJavascriptInterface(KuroAquariumAndroid(), "KuroAquariumAndroid")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse {
                    val uri = request.url
                    val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: ""
                    val host = uri.host?.lowercase(Locale.ROOT) ?: ""
                    if (scheme == "https" && host == HOST_ORIGIN) {
                        return assetLoader.shouldInterceptRequest(uri) ?: emptyResponse(404, "Not Found")
                    }
                    return emptyResponse(403, "Forbidden")
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    val uri = request.url
                    val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: ""
                    val host = uri.host?.lowercase(Locale.ROOT) ?: ""
                    val path = uri.path ?: ""
                    val isAquariumPage = scheme == "https" &&
                        host == HOST_ORIGIN &&
                        path == "/assets/web/android-aquarium.html"
                    return !isAquariumPage
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    pageReady = true
                }

                override fun onRenderProcessGone(
                    view: WebView?,
                    detail: RenderProcessGoneDetail?,
                ): Boolean {
                    if (!isFinishing && !isDestroyed) {
                        finish()
                    }
                    return true
                }
            }
        }
    }

    private fun emptyResponse(statusCode: Int, reasonPhrase: String): WebResourceResponse =
        WebResourceResponse(
            "text/plain",
            "utf-8",
            statusCode,
            reasonPhrase,
            mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(ByteArray(0)),
        )

    private fun triggerWebRefresh() {
        mainHandler.post {
            if (!pageReady || isFinishing || isDestroyed) return@post
            webView?.evaluateJavascript(
                "window.__kuroAquariumRefresh && window.__kuroAquariumRefresh();",
                null,
            )
        }
    }

    // ---- KuroPetListener Events ----

    override fun onAquariumChanged() {
        if (SystemClock.elapsedRealtime() < ignoreSelfAquariumRefreshUntilMs.get()) {
            return
        }
        triggerWebRefresh()
    }

    override fun onFishingStateChanged(state: KuroFishingState, source: String) {
        if (source == "aquarium") return
        triggerWebRefresh()
    }

    // ---- WebView @JavascriptInterface Bridge (`KuroAquariumAndroid`) ----

    private inner class KuroAquariumAndroid {

        @JavascriptInterface
        fun getAquariumStateJson(): String =
            KuroAquariumStore.getStateJson(applicationContext)

        @JavascriptInterface
        fun saveAquariumStateJson(json: String?): Boolean {
            val raw = json?.takeIf { it.isNotBlank() } ?: return false
            ignoreSelfAquariumRefreshUntilMs.set(SystemClock.elapsedRealtime() + SELF_SAVE_DEBOUNCE_MS)
            return KuroAquariumStore.saveStateJson(applicationContext, raw)
        }

        @JavascriptInterface
        fun getFishingStateJson(): String {
            val state = KuroPrefs.getFishingState(applicationContext)
            return KuroPrefs.fishingStateToJson(state, forceInactive = true).toString()
        }

        @JavascriptInterface
        fun saveFishingStateJson(json: String?): Boolean {
            val raw = json?.takeIf { it.isNotBlank() } ?: return false
            return runCatching {
                val merged = KuroPrefs.mergeFishingStateFromJson(applicationContext, raw)
                KuroEventBus.postFishingStateChanged(merged, "aquarium")
                true
            }.getOrDefault(false)
        }

        @JavascriptInterface
        fun getLocale(): String =
            KuroI18n.resolveLocale(applicationContext)

        @JavascriptInterface
        fun closeWindow() {
            mainHandler.post {
                if (!isFinishing && !isDestroyed) {
                    finish()
                }
            }
        }
    }
}
