package com.velix.app

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.lifecycleScope
import com.velix.app.core.AppSession
import com.velix.app.core.InstanceStore
import com.velix.app.core.LocalAppSession
import com.velix.app.core.PushManager
import com.velix.app.core.SecureStore
import com.velix.app.features.instances.InstanceListScreen
import com.velix.app.features.onboarding.OnboardingNavHost
import com.velix.app.features.onboarding.completeLogin
import com.velix.app.features.onboarding.redeemPairingLink
import com.velix.app.features.panel.PanelScreen
import com.velix.app.ui.theme.VelixTheme
import kotlinx.coroutines.launch

/**
 * Sem painel salvo: pareamento (QR) / login. Com painel: o próprio painel web
 * (PanelScreen). A lista de painéis abre pelo "Trocar de painel" do menu Mais.
 */
class MainActivity : ComponentActivity() {
    private val session by lazy { AppSession(InstanceStore(SecureStore(applicationContext))) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleIntent(intent)

        session.instanceStore.activeInstance.value?.let { active ->
            lifecycleScope.launch { PushManager.registerCurrentToken(active, session.apiClient(active)) }
        }

        setContent {
            VelixTheme {
                CompositionLocalProvider(LocalAppSession provides session) {
                    val instances by session.instanceStore.instances.collectAsState()
                    val active by session.instanceStore.activeInstance.collectAsState()
                    var showInstances by remember { mutableStateOf(false) }
                    var addingInstance by remember { mutableStateOf(false) }

                    val current = active
                    if (instances.isEmpty() || current == null) {
                        OnboardingNavHost(onFinished = {})
                    } else {
                        // Trocar de painel recria o WebView do zero (outra origem, outra sessão).
                        key(current.id) {
                            PanelScreen(
                                instance = current,
                                onSession = { token ->
                                    session.instanceStore.updateToken(current.id, token)?.let { updated ->
                                        lifecycleScope.launch { PushManager.registerCurrentToken(updated, session.apiClient(updated)) }
                                    }
                                },
                                onLogout = { session.instanceStore.remove(current) },
                                onSwitchInstance = { showInstances = true },
                                onAddAccount = {
                                    addingInstance = true
                                    showInstances = true
                                },
                            )
                        }
                    }

                    if (showInstances) {
                        Dialog(
                            onDismissRequest = {
                                showInstances = false
                                addingInstance = false
                            },
                            properties = DialogProperties(usePlatformDefaultWidth = false),
                        ) {
                            Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                                Box(Modifier.fillMaxSize()) {
                                    if (addingInstance) {
                                        OnboardingNavHost(onFinished = {
                                            addingInstance = false
                                            showInstances = false
                                        })
                                    } else {
                                        InstanceListScreen(
                                            onAddInstance = { addingInstance = true },
                                            onSelected = { showInstances = false },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent) {
        // QR do painel lido pela câmera: velix://parear?url=...&token=...
        val data = intent.data
        if (data != null && data.scheme == "velix") {
            val raw = data.toString()
            intent.data = null
            lifecycleScope.launch {
                try {
                    val (baseUrl, response) = redeemPairingLink(raw)
                    completeLogin(session, baseUrl, response)
                } catch (e: Exception) {
                    Toast.makeText(this@MainActivity, "O QR code expirou ou já foi usado. Gere um novo no painel (Mais → App móvel).", Toast.LENGTH_LONG).show()
                }
            }
            return
        }
        // Toque numa notificação: o painel manda `url` (caminho relativo);
        // avisos antigos só traziam `serverId`.
        val url = intent.getStringExtra("url")
        val serverId = intent.getStringExtra("serverId")
        when {
            url != null && url.startsWith("/") -> PushManager.pendingPath.value = url
            serverId != null -> PushManager.pendingPath.value = "/servers/$serverId"
        }
    }
}
