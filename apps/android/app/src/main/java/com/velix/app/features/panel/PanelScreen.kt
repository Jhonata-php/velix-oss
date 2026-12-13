package com.velix.app.features.panel

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.velix.app.core.Instance
import com.velix.app.core.PushManager
import org.json.JSONObject

/**
 * O app é o PAINEL: a tela inteira é o painel web da instância ativa, já
 * responsivo e sempre na versão do servidor — função nova no Velix aparece
 * aqui sem atualizar o app. O nativo fica com pareamento, notificações
 * (Firebase) e a troca entre painéis. Mesma ponte do app iOS
 * (`apps/web/lib/nativeApp.ts`): `window.VelixNative.postMessage(json)`.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun PanelScreen(
    instance: Instance,
    onSession: (String) -> Unit,
    onLogout: () -> Unit,
    onSwitchInstance: () -> Unit,
    onAddAccount: () -> Unit = onSwitchInstance,
) {
    val context = LocalContext.current
    val dark = isSystemInDarkTheme()
    var webView by remember { mutableStateOf<WebView?>(null) }
    var canGoBack by remember { mutableStateOf(false) }
    var fileCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    val pendingPath by PushManager.pendingPath.collectAsState()

    val fileChooser = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        fileCallback = null
    }
    val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        webView?.let { replyNotificationStatus(context, it) }
    }

    BackHandler(enabled = canGoBack) { webView?.goBack() }

    // Toque numa notificação: abre a tela certa do painel.
    LaunchedEffect(pendingPath, webView) {
        val path = pendingPath ?: return@LaunchedEffect
        val view = webView ?: return@LaunchedEffect
        PushManager.pendingPath.value = null
        if (path.startsWith("/") && !path.startsWith("//")) view.loadUrl(instance.baseUrl.trimEnd('/') + path)
    }

    DisposableEffect(instance.id) {
        onDispose { webView?.destroy() }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(if (dark) Color(0xFF0C0C0E) else Color(0xFFF4F4F5))
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                WebView(ctx).apply {
                    layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                    setBackgroundColor(if (dark) 0xFF0C0C0E.toInt() else 0xFFF4F4F5.toInt())
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.mediaPlaybackRequiresUserGesture = true
                    settings.setSupportMultipleWindows(false)
                    settings.userAgentString = settings.userAgentString + " VelixApp/Android"

                    val host = Uri.parse(instance.baseUrl).host
                    val origin = originOf(instance.baseUrl)
                    val script = sessionScript(origin, instance.accessToken)
                    val documentStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
                    if (documentStart) WebViewCompat.addDocumentStartJavaScript(this, script, setOf(origin))

                    addJavascriptInterface(
                        object {
                            @JavascriptInterface
                            fun postMessage(json: String) {
                                post {
                                    // Só aceita mensagem do próprio painel desta instância.
                                    if (Uri.parse(url ?: "").host != host) return@post
                                    val msg = try { JSONObject(json) } catch (e: Exception) { return@post }
                                    when (msg.optString("type")) {
                                        "session" -> msg.optString("token").takeIf { it.isNotEmpty() }?.let(onSession)
                                        "logout" -> onLogout()
                                        "switchInstance" -> onSwitchInstance()
                                        // "Adicionar servidor" do modal do painel: abre direto o pareamento/login.
                                        "addAccount" -> onAddAccount()
                                        "notificationStatus" -> replyNotificationStatus(context, this@apply)
                                        // O WebView do Android não tem navigator.share: o painel pede pra cá.
                                        "share" -> msg.optString("text").takeIf { it.isNotEmpty() }?.let { text ->
                                            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                                            try { ctx.startActivity(Intent.createChooser(send, null)) } catch (e: Exception) { /* sem app pra compartilhar */ }
                                        }
                                        "requestNotifications" -> when (notificationStatus(context)) {
                                            "notDetermined" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                                markAsked(context)
                                                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                                            }
                                            "denied" -> openNotificationSettings(context)
                                            else -> replyNotificationStatus(context, this@apply)
                                        }
                                    }
                                }
                            }
                        },
                        "VelixNative",
                    )

                    webViewClient = object : WebViewClient() {
                        private var injectedFallback = false

                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                            val target = request.url
                            if (target.scheme == "about" || target.scheme == "blob" || target.scheme == "data") return false
                            if (target.host == host) return false
                            // Fora do painel (docs, GitHub, o site de um app) abre no navegador.
                            try { ctx.startActivity(Intent(Intent.ACTION_VIEW, target)) } catch (e: Exception) { /* sem app pra abrir */ }
                            return true
                        }

                        override fun onPageFinished(view: WebView, url: String?) {
                            // WebView antigo sem script no início do documento: injeta
                            // a sessão depois e recarrega uma vez.
                            if (!documentStart && !injectedFallback && Uri.parse(url ?: "").host == host) {
                                injectedFallback = true
                                view.evaluateJavascript(script) { if (it == "\"injected\"") view.reload() }
                            }
                        }

                        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                            canGoBack = view.canGoBack()
                        }

                        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                            if (!request.isForMainFrame) return
                            view.loadDataWithBaseURL(null, offlinePage(host ?: "", instance.baseUrl, dark), "text/html", "utf-8", null)
                        }
                    }

                    webChromeClient = object : WebChromeClient() {
                        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                            fileCallback?.onReceiveValue(null)
                            fileCallback = callback
                            return try {
                                fileChooser.launch(params.createIntent())
                                true
                            } catch (e: Exception) {
                                fileCallback = null
                                false
                            }
                        }
                    }

                    setDownloadListener { url, _, _, _, _ ->
                        try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (e: Exception) { /* ignora */ }
                    }

                    loadUrl(instance.baseUrl.trimEnd('/') + "/dashboard")
                    webView = this
                }
            },
        )
    }
}

private fun originOf(baseUrl: String): String {
    val uri = Uri.parse(baseUrl)
    val port = if (uri.port != -1) ":${uri.port}" else ""
    return "${uri.scheme}://${uri.host}$port"
}

/** Coloca o token do pareamento no localStorage do painel ANTES de a página
 * rodar — uma vez por sessão do WebView (token expirado volta pro login, e
 * quem entrar de novo manda o token novo pela ponte "session"). */
private fun sessionScript(origin: String, token: String): String {
    val o = JSONObject.quote(origin)
    val t = JSONObject.quote(token)
    return """
        (function () {
          try {
            if (location.origin !== $o) return 'skip';
            if (sessionStorage.getItem('velix_native_session')) return 'skip';
            sessionStorage.setItem('velix_native_session', '1');
            if (!localStorage.getItem('velix_token')) { localStorage.setItem('velix_token', $t); return 'injected'; }
          } catch (e) {}
          return 'skip';
        })();
    """.trimIndent()
}

private const val PREFS = "velix_panel"

private fun markAsked(context: Context) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("notifications_asked", true).apply()
}

/** authorized / denied / notDetermined — mesmo vocabulário do app iOS. */
private fun notificationStatus(context: Context): String {
    if (NotificationManagerCompat.from(context).areNotificationsEnabled()) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return "authorized"
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return "authorized"
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val asked = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("notifications_asked", false)
        val activity = context as? Activity
        val canAskAgain = activity?.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS) == true
        if (!asked || canAskAgain) return "notDetermined"
    }
    return "denied"
}

private fun replyNotificationStatus(context: Context, webView: WebView) {
    val payload = JSONObject().put("type", "notificationStatus").put("status", notificationStatus(context))
    webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('velix-native', { detail: $payload }))", null)
}

private fun openNotificationSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    try { context.startActivity(intent) } catch (e: Exception) { /* ignora */ }
}

private fun offlinePage(host: String, baseUrl: String, dark: Boolean): String {
    val bg = if (dark) "#0c0c0e" else "#f4f4f5"
    val fg = if (dark) "#f4f4f5" else "#18181b"
    val retry = baseUrl.trimEnd('/') + "/dashboard"
    return """
        <!doctype html><html lang="pt-BR"><head><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:15px system-ui,sans-serif;background:$bg;color:$fg;text-align:center;padding:24px}
        h1{font-size:19px;margin:0 0 8px}p{color:#71717a;margin:0 0 20px;line-height:1.5}a{display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:11px 20px;border-radius:10px;font-weight:600}</style></head>
        <body><div><h1>Não foi possível abrir o painel</h1><p>Verifique a internet ou se $host está no ar.</p><a href="$retry">Tentar de novo</a></div></body></html>
    """.trimIndent()
}
