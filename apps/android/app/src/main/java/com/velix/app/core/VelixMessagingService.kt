package com.velix.app.core

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.velix.app.MainActivity
import com.velix.app.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Com o app ABERTO o Android entrega a notificação aqui em vez de mostrar —
 * antes nada aparecia. Também registra o token novo quando o Firebase troca.
 * Com o app fechado, o próprio sistema mostra e o toque abre a MainActivity
 * com os campos `data` (ex.: `url`) como extras.
 */
class VelixMessagingService : FirebaseMessagingService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNewToken(token: String) {
        val session = AppSession(InstanceStore(SecureStore(applicationContext)))
        scope.launch { PushManager.registerToken(token, session) }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val title = message.notification?.title ?: message.data["title"] ?: return
        val body = message.notification?.body ?: message.data["body"] ?: ""
        showNotification(applicationContext, title, body, message.data["url"])
    }

    companion object {
        const val CHANNEL_ID = "velix_alerts"

        fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(NotificationManager::class.java)
            if (manager.getNotificationChannel(CHANNEL_ID) != null) return
            val channel = NotificationChannel(CHANNEL_ID, "Alertas do Velix", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Servidor fora do ar, backups, deploys e atualizações"
            }
            manager.createNotificationChannel(channel)
        }

        fun showNotification(context: Context, title: String, body: String, url: String?) {
            ensureChannel(context)
            val intent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                url?.let { putExtra("url", it) }
            }
            val pending = PendingIntent.getActivity(
                context,
                (title + body).hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_velix)
                .setColor(0xFF7C3AED.toInt())
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .build()
            try {
                NotificationManagerCompat.from(context).notify((title + body).hashCode(), notification)
            } catch (e: SecurityException) {
                // sem permissão de notificação — o painel mostra o aviso pra ativar
            }
        }
    }
}
