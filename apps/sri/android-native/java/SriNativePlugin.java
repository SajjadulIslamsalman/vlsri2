package __APP_PACKAGE__;

import android.content.Intent;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The bridge between the app's page and the two Android services (voice outside the app, screen control).
 * The page reaches it as Capacitor.Plugins.SriNative (see src/agent/native.ts). It carries no logic of its own: every decision
 * about what is allowed lives in src/agent/policy.ts (before the call) and in SriControlService (at the moment of the action).
 */
@CapacitorPlugin(name = "SriNative")
public class SriNativePlugin extends Plugin {
  private static volatile SriNativePlugin instance;

  @Override
  public void load() {
    instance = this;
  }

  /** Called by SriVoiceService when it stops (the Stop button of the notification, or it could not start). */
  static void notifyVoiceStopped() {
    SriNativePlugin p = instance;
    if (p != null) p.notifyListeners("voiceStopped", new JSObject());
  }

  private static JSObject result(boolean ok, String message) {
    JSObject r = new JSObject();
    r.put("ok", ok);
    r.put("message", message);
    return r;
  }

  @PluginMethod
  public void status(PluginCall call) {
    JSObject r = new JSObject();
    r.put("control", SriControlService.instance != null);
    r.put("voiceService", SriVoiceService.running);
    r.put("sdk", Build.VERSION.SDK_INT);
    r.put("screenshot", Build.VERSION.SDK_INT >= 30);
    call.resolve(r);
  }

  @PluginMethod
  public void openAccessibilitySettings(PluginCall call) {
    try {
      Intent i = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
      i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      getContext().startActivity(i);
      call.resolve(result(true, "OK"));
    } catch (Exception e) {
      call.reject("SETTINGS_FAILED");
    }
  }

  @PluginMethod
  public void startVoiceService(PluginCall call) {
    try {
      Intent i = new Intent(getContext(), SriVoiceService.class);
      getContext().startForegroundService(i);
      call.resolve(result(true, "OK"));
    } catch (Exception e) {
      call.reject("VOICE_SERVICE_FAILED");
    }
  }

  @PluginMethod
  public void stopVoiceService(PluginCall call) {
    try {
      getContext().stopService(new Intent(getContext(), SriVoiceService.class));
    } catch (Exception e) {
      // already stopped
    }
    call.resolve(result(true, "OK"));
  }

  @PluginMethod
  public void look(final PluginCall call) {
    final SriControlService s = SriControlService.instance;
    if (s == null) {
      call.reject("CONTROL_OFF");
      return;
    }
    final SriControlService.Look l = s.look();
    final JSObject r = new JSObject();
    r.put("allowed", l.allowed);
    r.put("app", l.app);
    r.put("width", l.width);
    r.put("height", l.height);
    JSArray labels = new JSArray();
    for (String x : l.labels) labels.put(x);
    r.put("labels", labels);
    Boolean shot = call.getBoolean("shot", true);
    if (shot == null || !shot || !l.allowed) {
      call.resolve(r);
      return;
    }
    Integer mw = call.getInt("maxWidth", 720);
    int maxWidth = Math.max(240, Math.min(1080, mw == null ? 720 : mw));
    s.screenshot(maxWidth, new SriControlService.ShotDone() {
      @Override
      public void run(String base64Jpeg, String message) {
        r.put("shotMessage", message);
        if (base64Jpeg != null) r.put("image", base64Jpeg);
        call.resolve(r);
      }
    });
  }

  private SriControlService control(PluginCall call) {
    SriControlService s = SriControlService.instance;
    if (s == null) call.reject("CONTROL_OFF");
    return s;
  }

  private static SriControlService.Done reply(final PluginCall call) {
    return new SriControlService.Done() {
      @Override
      public void run(boolean ok, String message) {
        call.resolve(result(ok, message));
      }
    };
  }

  private static float num(PluginCall call, String key) {
    Float f = call.getFloat(key, 0f);
    return f == null ? 0f : f;
  }

  @PluginMethod
  public void tap(PluginCall call) {
    SriControlService s = control(call);
    if (s == null) return;
    s.tap(num(call, "x"), num(call, "y"), reply(call));
  }

  @PluginMethod
  public void swipe(PluginCall call) {
    SriControlService s = control(call);
    if (s == null) return;
    Integer ms = call.getInt("durationMs", 600);
    s.swipe(num(call, "x1"), num(call, "y1"), num(call, "x2"), num(call, "y2"), ms == null ? 600 : ms, reply(call));
  }

  @PluginMethod
  public void clickText(PluginCall call) {
    SriControlService s = control(call);
    if (s == null) return;
    s.clickText(call.getString("text"), reply(call));
  }

  @PluginMethod
  public void typeText(PluginCall call) {
    SriControlService s = control(call);
    if (s == null) return;
    s.typeText(call.getString("text"), reply(call));
  }

  @PluginMethod
  public void back(PluginCall call) {
    SriControlService s = control(call);
    if (s == null) return;
    s.back(reply(call));
  }
}
