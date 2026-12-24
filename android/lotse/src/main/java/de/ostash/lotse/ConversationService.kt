package de.ostash.lotse

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Hält Lotse im Gesprächsmodus am Leben, auch wenn der Bildschirm gesperrt ist. Android verlangt dafür einen Vordergrunddienst
 * mit Mikrofon und eine sichtbare Meldung „Lotse hört zu“. Die Sprache selbst läuft weiter im LotseViewModel.
 */
class ConversationService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Lotse hört zu", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("Lotse hört zu")
            .setContentText("Sag „Tschüss“ zum Beenden. Tippe zum Öffnen.")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
        runCatching {
            ServiceCompat.startForeground(this, ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        }.onFailure { stopSelf() }
        return START_NOT_STICKY
    }

    companion object {
        private const val CHANNEL = "lotse_gespraech"
        private const val ID = 17

        fun start(ctx: Context) {
            ContextCompat.startForegroundService(ctx, Intent(ctx, ConversationService::class.java))
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, ConversationService::class.java))
        }
    }
}
