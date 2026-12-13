package com.velix.app.core

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.tasks.await
import kotlinx.serialization.Serializable

@Serializable
private data class RegisterDeviceBody(val platform: String = "android", val fcmToken: String)

/** Registra o token FCM em cada instância logada (mesmo token físico do
 * aparelho, um POST /push/devices por instância — espelha o app iOS).
 *
 * Firebase só existe de verdade se `google-services.json` estava presente no
 * build (ver Task 10 Step 1/app/build.gradle.kts) — sem isso, `FirebaseApp`
 * nunca é inicializado e qualquer chamada a `FirebaseMessaging` derrubaria o
 * app. [configure] é chamado uma única vez em `VelixApplication.onCreate()`
 * com um `Context` de verdade e guarda o resultado num Boolean em cache — daí
 * em diante nenhum outro ponto do app precisa segurar uma referência a
 * `Context` só pra checar isso de novo. */
object PushManager {
    private var firebaseConfigured = false

    /** Mesmo topic que o velix-admin usa pra mandar avisos manuais (manutenção,
     * mudança de preço) — ver internal/firebase/firebase.go no repositório
     * velix-admin. Trocar aqui sem trocar lá quebra o envio silenciosamente:
     * o velix-admin continua "enviando com sucesso", só que pra ninguém. */
    private const val BROADCAST_TOPIC = "velix_broadcast"

    /** Caminho do painel a abrir ao tocar numa notificação (ex.: "/projects/1"). */
    val pendingPath = MutableStateFlow<String?>(null)

    fun configure(context: Context) {
        firebaseConfigured = FirebaseApp.getApps(context).isNotEmpty()
        if (firebaseConfigured) {
            // Fire-and-forget: uma falha aqui (sem rede no primeiro boot, por
            // exemplo) não deve travar a inicialização do app, e o SDK do
            // Firebase já tenta de novo sozinho em background.
            FirebaseMessaging.getInstance().subscribeToTopic(BROADCAST_TOPIC)
        }
    }

    /** `token` pode falhar (ou nunca ter sido emitido) mesmo com Firebase
     * configurado — rede, Play Services ausente no emulador, etc. Falha de
     * registro nunca deve derrubar o fluxo de login/onboarding. */
    suspend fun registerCurrentToken(instance: Instance, apiClient: ApiClient) {
        if (!firebaseConfigured) return
        val token = try { FirebaseMessaging.getInstance().token.await() } catch (e: Exception) { return }
        try {
            apiClient.post<Unit>("/push/devices", RegisterDeviceBody(fcmToken = token))
        } catch (e: Exception) {
            // falha de registro não deve derrubar o fluxo de login/onboarding
        }
    }

    /** Registra um token novo (o Firebase troca de tempos em tempos) em todas as
     * instâncias — sem isto as notificações paravam sem aviso. */
    suspend fun registerToken(token: String, session: AppSession) {
        if (!firebaseConfigured) return
        for (instance in session.instanceStore.instances.value) {
            try {
                session.apiClient(instance).post<Unit>("/push/devices", RegisterDeviceBody(fcmToken = token))
            } catch (e: Exception) {
                // instância fora do ar ou sessão expirada: tenta de novo na próxima abertura
            }
        }
    }
}
