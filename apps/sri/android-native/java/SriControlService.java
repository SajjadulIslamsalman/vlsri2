package __APP_PACKAGE__;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Path;
import android.graphics.Rect;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Lets SRI AI operate TradingView and MetaTrader 5 on the screen, and ONLY those two apps.
 *
 * The person switches this on themselves in Android's Accessibility settings, and can switch it off there at any moment.
 * What it will and will not do is decided HERE, in code, not by the AI:
 *   1. It acts only while the window in front belongs to one of ALLOWED_PACKAGES. This is checked at the moment of every
 *      single action, from the window itself, so a stale "last app" can never send a tap to another app.
 *   2. It never presses, and never types into, a button that moves money or changes an order (ORDER_WORDS: Buy, Sell,
 *      Place, Confirm, Close, Delete, Modify, Submit). Those are blocked for a tap on the spot as well as for "click this text".
 *      The person presses them.
 *   3. It never types into a password field, and never types more than a short text.
 *   4. It does not read the screen of any other app, and a screenshot is taken only inside an allowed app.
 */
public class SriControlService extends AccessibilityService {

  /** Result of one action. */
  public interface Done {
    void run(boolean ok, String message);
  }

  /** Result of a screenshot: base64 JPEG (or null) and a short message. */
  public interface ShotDone {
    void run(String base64Jpeg, String message);
  }

  /** What is on screen: whether an allowed app is in front, which one, the screen size and the visible labels. */
  public static final class Look {
    public boolean allowed = false;
    public String app = null;
    public int width = 0;
    public int height = 0;
    public final List<String> labels = new ArrayList<>();
  }

  static volatile SriControlService instance;

  /** The only apps this service will act in. Keep in step with ALLOWED_APPS in src/agent/policy.ts (a test compares them). */
  static final String[] ALLOWED_PACKAGES = {"com.tradingview.tradingviewapp", "net.metaquotes.metatrader5"};
  static final String[] ALLOWED_NAMES = {"TradingView", "MetaTrader 5"};

  /** Keep in step with ORDER_WORDS in src/agent/policy.ts (a test compares them). */
  static final String ORDER_WORDS_REGEX = "\\b(buy|sell|place|confirm|close|delete|modify|submit)\\b";
  private static final Pattern ORDER_WORDS = Pattern.compile(ORDER_WORDS_REGEX, Pattern.CASE_INSENSITIVE);

  private static final int MAX_LABELS = 80;
  private static final int MAX_DEPTH = 25;
  private static final int MAX_TEXT = 100;

  @Override
  protected void onServiceConnected() {
    super.onServiceConnected();
    instance = this;
  }

  @Override
  public boolean onUnbind(Intent intent) {
    if (instance == this) instance = null;
    return super.onUnbind(intent);
  }

  @Override
  public void onDestroy() {
    if (instance == this) instance = null;
    super.onDestroy();
  }

  @Override
  public void onAccessibilityEvent(AccessibilityEvent event) {
    // nothing: what is on screen is read only when an action asks for it, and only inside an allowed app
  }

  @Override
  public void onInterrupt() {
  }

  // ── safety checks ─────────────────────────────────────────────────────────

  /** The root of the window in front, but only when it belongs to an allowed app. Otherwise null. */
  private AccessibilityNodeInfo allowedRoot() {
    AccessibilityNodeInfo root = getRootInActiveWindow();
    if (root == null) return null;
    CharSequence pkg = root.getPackageName();
    if (pkg == null) return null;
    String p = pkg.toString();
    for (String a : ALLOWED_PACKAGES) {
      if (a.equals(p)) return root;
    }
    return null;
  }

  private static String appName(CharSequence pkg) {
    if (pkg == null) return null;
    String p = pkg.toString();
    for (int i = 0; i < ALLOWED_PACKAGES.length; i++) {
      if (ALLOWED_PACKAGES[i].equals(p)) return ALLOWED_NAMES[i];
    }
    return null;
  }

  /** Words of a label: camelCase and punctuation (including view ids such as "btn_buy") become spaces. */
  static String normalize(String s) {
    if (s == null) return "";
    return s.replaceAll("([a-z])([A-Z])", "$1 $2").replaceAll("[^A-Za-z]+", " ");
  }

  static boolean isOrderLabel(String s) {
    return ORDER_WORDS.matcher(normalize(s)).find();
  }

  private static String labelOf(AccessibilityNodeInfo n) {
    StringBuilder sb = new StringBuilder();
    CharSequence t = n.getText();
    if (t != null) sb.append(t);
    CharSequence d = n.getContentDescription();
    if (d != null) sb.append(' ').append(d);
    String id = n.getViewIdResourceName();
    if (id != null) sb.append(' ').append(id);
    return sb.toString();
  }

  private static AccessibilityNodeInfo nodeAt(AccessibilityNodeInfo n, int x, int y, int depth) {
    if (n == null || depth > MAX_DEPTH) return null;
    Rect r = new Rect();
    n.getBoundsInScreen(r);
    if (!r.contains(x, y)) return null;
    for (int i = 0; i < n.getChildCount(); i++) {
      AccessibilityNodeInfo hit = nodeAt(n.getChild(i), x, y, depth + 1);
      if (hit != null) return hit;
    }
    return n;
  }

  /** True when the thing under this point, or one of its few parents, is an order button. */
  private static boolean orderButtonAt(AccessibilityNodeInfo root, int x, int y) {
    AccessibilityNodeInfo n = nodeAt(root, x, y, 0);
    for (int up = 0; n != null && up < 5; up++) {
      if (isOrderLabel(labelOf(n))) return true;
      n = n.getParent();
    }
    return false;
  }

  private int[] toPixels(float nx, float ny) {
    DisplayMetrics dm = getResources().getDisplayMetrics();
    float cx = Math.max(0f, Math.min(1000f, nx));
    float cy = Math.max(0f, Math.min(1000f, ny));
    return new int[] {Math.round(cx / 1000f * (dm.widthPixels - 1)), Math.round(cy / 1000f * (dm.heightPixels - 1))};
  }

  // ── reading ───────────────────────────────────────────────────────────────

  public Look look() {
    Look l = new Look();
    DisplayMetrics dm = getResources().getDisplayMetrics();
    l.width = dm.widthPixels;
    l.height = dm.heightPixels;
    AccessibilityNodeInfo root = allowedRoot();
    if (root == null) return l;
    l.allowed = true;
    l.app = appName(root.getPackageName());
    collect(root, l.labels, 0);
    return l;
  }

  private static void collect(AccessibilityNodeInfo n, List<String> out, int depth) {
    if (n == null || out.size() >= MAX_LABELS || depth > MAX_DEPTH) return;
    if (n.isVisibleToUser() && !n.isPassword()) {
      CharSequence t = n.getText();
      CharSequence d = n.getContentDescription();
      String s = t != null && t.length() > 0 ? t.toString() : (d != null ? d.toString() : "");
      s = s.trim();
      if (s.length() > 40) s = s.substring(0, 40);
      if (!s.isEmpty() && !out.contains(s)) out.add(s);
    }
    for (int i = 0; i < n.getChildCount(); i++) collect(n.getChild(i), out, depth + 1);
  }

  public void screenshot(final int maxWidth, final ShotDone done) {
    if (Build.VERSION.SDK_INT < 30) {
      done.run(null, "SCREENSHOT_NEEDS_ANDROID_11");
      return;
    }
    if (allowedRoot() == null) {
      done.run(null, "NOT_ALLOWED_APP");
      return;
    }
    takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
      @Override
      public void onSuccess(ScreenshotResult result) {
        try {
          HardwareBuffer hb = result.getHardwareBuffer();
          Bitmap hw = Bitmap.wrapHardwareBuffer(hb, result.getColorSpace());
          if (hw == null) {
            hb.close();
            done.run(null, "SCREENSHOT_EMPTY");
            return;
          }
          Bitmap soft = hw.copy(Bitmap.Config.ARGB_8888, false);
          hw.recycle();
          hb.close();
          if (soft == null) {
            done.run(null, "SCREENSHOT_EMPTY");
            return;
          }
          Bitmap out = soft;
          if (soft.getWidth() > maxWidth) {
            int h = Math.round(soft.getHeight() * (maxWidth / (float) soft.getWidth()));
            out = Bitmap.createScaledBitmap(soft, maxWidth, h, true);
          }
          ByteArrayOutputStream bos = new ByteArrayOutputStream();
          out.compress(Bitmap.CompressFormat.JPEG, 60, bos);
          done.run(Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP), "OK");
        } catch (Throwable e) {
          done.run(null, "SCREENSHOT_FAILED");
        }
      }

      @Override
      public void onFailure(int errorCode) {
        done.run(null, "SCREENSHOT_FAILED_" + errorCode);
      }
    });
  }

  // ── acting ────────────────────────────────────────────────────────────────

  /** Tap at a point given as 0..1000 across and down the screen. */
  public void tap(float nx, float ny, Done done) {
    AccessibilityNodeInfo root = allowedRoot();
    if (root == null) {
      done.run(false, "NOT_ALLOWED_APP");
      return;
    }
    int[] p = toPixels(nx, ny);
    if (orderButtonAt(root, p[0], p[1])) {
      done.run(false, "BLOCKED_ORDER_BUTTON");
      return;
    }
    Path path = new Path();
    path.moveTo(p[0], p[1]);
    dispatch(path, 60, done);
  }

  /** Drag from one point to another (scroll, move a chart, draw a line). Points are 0..1000. */
  public void swipe(float nx1, float ny1, float nx2, float ny2, int durationMs, Done done) {
    AccessibilityNodeInfo root = allowedRoot();
    if (root == null) {
      done.run(false, "NOT_ALLOWED_APP");
      return;
    }
    int[] a = toPixels(nx1, ny1);
    int[] b = toPixels(nx2, ny2);
    if (orderButtonAt(root, a[0], a[1])) {
      done.run(false, "BLOCKED_ORDER_BUTTON");
      return;
    }
    Path path = new Path();
    path.moveTo(a[0], a[1]);
    path.lineTo(b[0], b[1]);
    dispatch(path, Math.max(150, Math.min(3000, durationMs)), done);
  }

  private void dispatch(Path path, long durationMs, final Done done) {
    GestureDescription.Builder builder = new GestureDescription.Builder();
    builder.addStroke(new GestureDescription.StrokeDescription(path, 0, durationMs));
    boolean accepted = dispatchGesture(builder.build(), new GestureResultCallback() {
      @Override
      public void onCompleted(GestureDescription gestureDescription) {
        done.run(true, "OK");
      }

      @Override
      public void onCancelled(GestureDescription gestureDescription) {
        done.run(false, "GESTURE_CANCELLED");
      }
    }, null);
    if (!accepted) done.run(false, "GESTURE_REJECTED");
  }

  /** Press a button or menu item by its visible label. */
  public void clickText(String text, Done done) {
    AccessibilityNodeInfo root = allowedRoot();
    if (root == null) {
      done.run(false, "NOT_ALLOWED_APP");
      return;
    }
    if (text == null || text.trim().isEmpty() || text.length() > 60) {
      done.run(false, "BAD_TEXT");
      return;
    }
    if (isOrderLabel(text)) {
      done.run(false, "BLOCKED_ORDER_BUTTON");
      return;
    }
    List<AccessibilityNodeInfo> found = root.findAccessibilityNodeInfosByText(text);
    if (found == null) {
      done.run(false, "NOT_FOUND");
      return;
    }
    for (AccessibilityNodeInfo n : found) {
      if (!n.isVisibleToUser()) continue;
      AccessibilityNodeInfo target = n;
      for (int up = 0; target != null && !target.isClickable() && up < 4; up++) target = target.getParent();
      if (target == null || !target.isClickable()) continue;
      if (isOrderLabel(labelOf(target)) || isOrderLabel(labelOf(n))) {
        done.run(false, "BLOCKED_ORDER_BUTTON");
        return;
      }
      boolean ok = target.performAction(AccessibilityNodeInfo.ACTION_CLICK);
      done.run(ok, ok ? "OK" : "CLICK_FAILED");
      return;
    }
    done.run(false, "NOT_FOUND");
  }

  /** Type a short text into the field that has the focus (never a password field). */
  public void typeText(String text, Done done) {
    AccessibilityNodeInfo root = allowedRoot();
    if (root == null) {
      done.run(false, "NOT_ALLOWED_APP");
      return;
    }
    if (text == null || text.length() > MAX_TEXT) {
      done.run(false, "BAD_TEXT");
      return;
    }
    AccessibilityNodeInfo f = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
    if (f == null || !f.isEditable() || f.isPassword()) {
      done.run(false, "NO_TEXT_FIELD");
      return;
    }
    Bundle args = new Bundle();
    args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
    boolean ok = f.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
    done.run(ok, ok ? "OK" : "TYPE_FAILED");
  }

  /** The Back button. Only while an allowed app is in front. */
  public void back(Done done) {
    if (allowedRoot() == null) {
      done.run(false, "NOT_ALLOWED_APP");
      return;
    }
    boolean ok = performGlobalAction(GLOBAL_ACTION_BACK);
    done.run(ok, ok ? "OK" : "BACK_FAILED");
  }
}
