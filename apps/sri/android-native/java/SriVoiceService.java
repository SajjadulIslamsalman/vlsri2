package __APP_PACKAGE__;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.IBinder;

/**
 * Keeps SRI AI's voice conversation alive while TradingView or MetaTrader 5 is in front.
 *
 * Android only lets an app keep the microphone open in the background through a FOREGROUND service of type "microphone",
 * and such a service must show a notification that cannot be hidden. That is the point: the person can always see that the
 * microphone is on, and can stop it from the notification. The service is started only when the person starts a voice
 * conversation and turned off when it ends. It does nothing else: the conversation itself still runs in the app.
 */
public class SriVoiceService extends Service {
  public static final String ACTION_STOP = "__APP_PACKAGE__.action.STOP_VOICE";
  private static final String CHANNEL_ID = "sri_voice";
  private static final int NOTIFICATION_ID = 7201;

  static volatile boolean running = false;

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    if (intent != null && ACTION_STOP.equals(intent.getAction())) {
      running = false;
      stopForeground(true);
      stopSelf();
      SriNativePlugin.notifyVoiceStopped();
      return START_NOT_STICKY;
    }
    try {
      createChannel();
      Notification n = buildNotification();
      if (Build.VERSION.SDK_INT >= 29) {
        startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
      } else {
        startForeground(NOTIFICATION_ID, n);
      }
      running = true;
    } catch (Exception e) {
      // not allowed to start (microphone permission missing, or started from the background): tell the app so it ends the conversation
      running = false;
      stopSelf();
      SriNativePlugin.notifyVoiceStopped();
    }
    return START_NOT_STICKY;
  }

  @Override
  public void onDestroy() {
    running = false;
    super.onDestroy();
  }

  private void createChannel() {
    NotificationManager nm = getSystemService(NotificationManager.class);
    if (nm == null) return;
    NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "SRI AI voice", NotificationManager.IMPORTANCE_LOW);
    ch.setDescription("Shown while SRI AI is listening, so you always know the microphone is on.");
    nm.createNotificationChannel(ch);
  }

  private Notification buildNotification() {
    Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
    PendingIntent openPi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    Intent stop = new Intent(this, SriVoiceService.class);
    stop.setAction(ACTION_STOP);
    PendingIntent stopPi = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    Notification.Action stopAction = new Notification.Action.Builder(
        Icon.createWithResource(this, android.R.drawable.ic_menu_close_clear_cancel), "Stop", stopPi).build();
    return new Notification.Builder(this, CHANNEL_ID)
        .setContentTitle("SRI AI is listening")
        .setContentText("The microphone is on until you stop it.")
        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setContentIntent(openPi)
        .setOngoing(true)
        .addAction(stopAction)
        .build();
  }
}
