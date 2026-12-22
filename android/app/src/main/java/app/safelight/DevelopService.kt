package app.safelight

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/** Keeps the work alive and shows its progress while the user does something else. */
class DevelopService : Service() {
    private val developer get() = (application as SafelightApp).developer
    private val manager get() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    private var lock: PowerManager.WakeLock? = null
    private var shown = -1

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == CANCEL) { developer.cancelAll(); return START_NOT_STICKY }
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Developing photos", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
        val type = when {
            Build.VERSION.SDK_INT >= 35 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING
            Build.VERSION.SDK_INT >= 29 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            else -> 0
        }
        try {
            // Called directly: ServiceCompat drops the media processing type, which it does not know.
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, notification("Getting ready", 0), type) else startForeground(ID, notification("Getting ready", 0))
        } catch (e: RuntimeException) {
            // The system refused, for example because the app has just left the screen. The work goes on without it.
            Log.w("Safelight", "no foreground service", e)
            stopSelf()
            return START_NOT_STICKY
        }
        if (lock == null)
            lock = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "safelight:develop").apply { acquire(3 * 60 * 60 * 1000L) }
        developer.status = { name, percent ->
            if (name == null) ContextCompat.getMainExecutor(this).execute { finish() }
            else if (percent != shown) { shown = percent; manager.notify(ID, notification(name, percent)) }
        }
        if (!developer.busy) finish()
        return START_NOT_STICKY
    }

    private fun finish() {
        if (developer.busy) return
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /** Android limits how long such a service may run. The job itself is not stopped. */
    override fun onTimeout(startId: Int, fgsType: Int) { stopSelf() }

    override fun onDestroy() {
        developer.status = null
        lock?.let { if (it.isHeld) it.release() }
        lock = null
        super.onDestroy()
    }

    private fun notification(name: String, percent: Int): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val cancel = PendingIntent.getService(this, 1, Intent(this, DevelopService::class.java).setAction(CANCEL), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification).setColor(0xFFE2371F.toInt()).setContentTitle("Developing").setContentText(name)
            .setProgress(100, percent, percent == 0).setOngoing(true).setOnlyAlertOnce(true).setSilent(true).setContentIntent(open)
            .addAction(0, "Cancel", cancel).setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE).build()
    }

    companion object {
        private const val CHANNEL = "develop"
        private const val CANCEL = "app.safelight.CANCEL"
        private const val ID = 1
        fun start(context: Context) = ContextCompat.startForegroundService(context, Intent(context, DevelopService::class.java))
    }
}
