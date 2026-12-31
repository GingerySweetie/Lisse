#!/usr/bin/env bash
# Post-sync overlay: after `npx cap sync android` regenerates the
# native scaffold, inject our custom Kotlin + Java plugins, our
# MainActivity (registering the plugins), manifest permissions +
# intent filters, gradle Kotlin support, and a stable debug keystore
# so successive APK installs upgrade in place.
#
# Lives outside the gitignored /android/ tree so the source of truth
# survives CI runs. Idempotent — re-running this on an already
# patched android/ is safe.
set -euo pipefail

ANDROID_DIR="$(pwd)/android"
OVERLAY_DIR="$(pwd)/native-android-overlay"

if [ ! -d "$ANDROID_DIR" ]; then
  echo "[postsync] android/ missing — run 'npx cap sync android' first" >&2
  exit 1
fi

# 1. Copy overlay sources (Kotlin + Java) into the generated app module.
#    Overwrites the boilerplate MainActivity that Capacitor 8 generates
#    (the boilerplate doesn't register our plugins). Capacitor 8 may
#    generate MainActivity.java; we replace it with the Kotlin version.
echo "[postsync] copying overlay sources"
# Wipe any pre-existing MainActivity from Capacitor scaffolding so a
# stray .java doesn't clash with our .kt.
rm -f "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/MainActivity.java" \
      "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/MainActivity.kt" \
      "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/"*.java \
      "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/"*.kt 2>/dev/null || true
cp -r "$OVERLAY_DIR/app/src/main/java/." "$ANDROID_DIR/app/src/main/java/"
mkdir -p "$ANDROID_DIR/app/src/test/java"
cp -r "$OVERLAY_DIR/app/src/test/java/." "$ANDROID_DIR/app/src/test/java/"

# 1b. Copy overlay res/ — custom adaptive icon (wisteria mark) and
#     splash drawable replace Capacitor's stock assets.
if [ -d "$OVERLAY_DIR/app/src/main/res" ]; then
  echo "[postsync] copying overlay res (icons, splash)"
  cp -r "$OVERLAY_DIR/app/src/main/res/." "$ANDROID_DIR/app/src/main/res/"
  # @capacitor/splash-screen ships a stock drawable/splash.png. Our
  # overlay provides splash.xml with the same resource name → gradle's
  # resource merger fails with "Duplicate resources". Drop the PNG so
  # our XML wins.
  find "$ANDROID_DIR/app/src/main/res" -type f -name 'splash.png' -delete || true
  # Capacitor 8 scaffolds .webp launcher icons in every mipmap-*. Our
  # overlay drops .png at the same resource names — gradle then sees
  # "ic_launcher.webp" + "ic_launcher.png" in the same folder and
  # bails with "Duplicate resources". Sweep the webp originals out
  # after the cp so our PNGs win.
  find "$ANDROID_DIR/app/src/main/res" -type d -name 'mipmap-*' \
    -not -name 'mipmap-anydpi-*' | while read -r d; do
    rm -f "$d/ic_launcher.webp" "$d/ic_launcher_round.webp" \
          "$d/ic_launcher_foreground.webp" 2>/dev/null || true
  done
fi

# 2a. Bump minSdkVersion → 26 in android/variables.gradle.
#     Capacitor 8's scaffold defaults to 24. @capgo/capacitor-health
#     needs ≥ 26 (Health Connect doesn't exist below it), and that's
#     the floor we now demand. Idempotent: sed only fires when the
#     value is still 24.
VARS="$ANDROID_DIR/variables.gradle"
if [ -f "$VARS" ] && grep -qE 'minSdkVersion[[:space:]]*=[[:space:]]*24' "$VARS"; then
  echo "[postsync] bumping minSdkVersion 24 → 26 (Health Connect floor)"
  sed -i.bak -E 's/minSdkVersion[[:space:]]*=[[:space:]]*24/minSdkVersion = 26/' "$VARS"
  rm -f "$VARS.bak"
fi

# 2. Patch AndroidManifest.xml:
#    - ACTIVITY_RECOGNITION (step counter sensor)
#    - PACKAGE_USAGE_STATS (special access, granted via Settings)
#    - QUERY_ALL_PACKAGES (so app labels resolve on Android 11+)
#    - Share intent filter on MainActivity for SEND + SEND_MULTIPLE
#    - BillSnifferService registration
MANIFEST="$ANDROID_DIR/app/src/main/AndroidManifest.xml"
ensure_tools_ns() {
  if ! grep -q 'xmlns:tools=' "$MANIFEST"; then
    sed -i.bak \
      's|<manifest |<manifest xmlns:tools="http://schemas.android.com/tools" |' \
      "$MANIFEST"
    rm -f "$MANIFEST.bak"
  fi
}
if ! grep -q 'android.permission.ACTIVITY_RECOGNITION' "$MANIFEST"; then
  echo "[postsync] adding ACTIVITY_RECOGNITION permission"
  sed -i.bak \
    's|<application|<uses-permission android:name="android.permission.ACTIVITY_RECOGNITION" />\n    <application|' \
    "$MANIFEST"
  rm -f "$MANIFEST.bak"
fi
if ! grep -q 'android.permission.PACKAGE_USAGE_STATS' "$MANIFEST"; then
  echo "[postsync] adding PACKAGE_USAGE_STATS permission"
  ensure_tools_ns
  sed -i.bak \
    's|<application|<uses-permission android:name="android.permission.PACKAGE_USAGE_STATS" tools:ignore="ProtectedPermissions" />\n    <application|' \
    "$MANIFEST"
  rm -f "$MANIFEST.bak"
fi
if ! grep -q 'android.permission.FOREGROUND_SERVICE"' "$MANIFEST"; then
  echo "[postsync] adding FOREGROUND_SERVICE permission"
  sed -i.bak \
    's|<application|<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />\n    <application|' \
    "$MANIFEST"
  rm -f "$MANIFEST.bak"
fi
if ! grep -q 'android.permission.FOREGROUND_SERVICE_DATA_SYNC' "$MANIFEST"; then
  echo "[postsync] adding FOREGROUND_SERVICE_DATA_SYNC permission"
  sed -i.bak \
    's|<application|<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />\n    <application|' \
    "$MANIFEST"
  rm -f "$MANIFEST.bak"
fi
if ! grep -q 'android.permission.ACCESS_NETWORK_STATE' "$MANIFEST"; then
  echo "[postsync] adding ACCESS_NETWORK_STATE permission"
  sed -i.bak \
    's|<application|<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />\n    <application|' \
    "$MANIFEST"
  rm -f "$MANIFEST.bak"
fi
if ! grep -q 'android.permission.RECEIVE_BOOT_COMPLETED' "$MANIFEST"; then
  echo "[postsync] adding RECEIVE_BOOT_COMPLETED permission"
  sed -i.bak \
    's|<application|<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />\n    <application|' \
    "$MANIFEST"
  rm -f "$MANIFEST.bak"
fi
if ! grep -q 'android.permission.POST_NOTIFICATIONS' "$MANIFEST"; then
  echo "[postsync] adding POST_NOTIFICATIONS permission"
  sed -i.bak \
    's|<application|<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n    <application|' \
    "$MANIFEST"
  rm -f "$MANIFEST.bak"
fi
if ! grep -q 'android.permission.QUERY_ALL_PACKAGES' "$MANIFEST"; then
  echo "[postsync] adding QUERY_ALL_PACKAGES permission"
  ensure_tools_ns
  sed -i.bak \
    's|<application|<uses-permission android:name="android.permission.QUERY_ALL_PACKAGES" tools:ignore="QueryAllPackagesPermission" />\n    <application|' \
    "$MANIFEST"
  rm -f "$MANIFEST.bak"
fi

# Inject share intent-filter + BillSnifferService registration via Python.
python3 - "$MANIFEST" << 'PY'
import sys, re
p = sys.argv[1]
src = open(p).read()

share_filter = """            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
                <data android:mimeType="application/epub+zip" />
                <data android:mimeType="application/zip" />
                <data android:mimeType="application/octet-stream" />
            </intent-filter>
"""
if "android.intent.action.SEND" not in src:
    src = re.sub(
        r'(<activity\b[^>]*MainActivity[^>]*>)(.*?)(</activity>)',
        lambda m: m.group(1) + m.group(2) + share_filter + m.group(3),
        src,
        count=1,
        flags=re.DOTALL,
    )

sniffer_service = """        <service
            android:name="com.gingery.wisteria.plugins.BillSnifferService"
            android:label="Wisteria 账单识别"
            android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"
            android:exported="true">
            <intent-filter>
                <action android:name="android.service.notification.NotificationListenerService" />
            </intent-filter>
        </service>
"""
if "BillSnifferService" not in src:
    src = re.sub(r'(\s*</application>)', '\n' + sniffer_service + r'\1', src, count=1)

# PaymentAccessibilityService registration. The service is declared so it
# can be bound, but it stays inert until the user (a) turns on the in-app
# toggle and (b) flips the system-level accessibility switch. Default OFF.
access_service = """        <service
            android:name="com.gingery.wisteria.plugins.PaymentAccessibilityService"
            android:label="Wisteria 支付识别"
            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE"
            android:exported="true">
            <intent-filter>
                <action android:name="android.accessibilityservice.AccessibilityService" />
            </intent-filter>
            <meta-data
                android:name="android.accessibilityservice"
                android:resource="@xml/payment_accessibility_config" />
        </service>
"""
if "PaymentAccessibilityService" not in src:
    src = re.sub(r'(\s*</application>)', '\n' + access_service + r'\1', src, count=1)

# InAppBrowserActivity registration. singleTask so switching out of the
# app and back doesn't recreate the WebView (preserves cookies + any
# WebSocket / SSE connection the page has open).
browser_activity = """        <activity
            android:name="com.gingery.wisteria.plugins.InAppBrowserActivity"
            android:launchMode="singleTask"
            android:exported="false"
            android:hardwareAccelerated="true"
            android:configChanges="orientation|screenSize|keyboardHidden" />
"""
if "InAppBrowserActivity" not in src:
    src = re.sub(r'(\s*</application>)', '\n' + browser_activity + r'\1', src, count=1)

chatgpt_login_service = """        <service
            android:name="com.gingery.wisteria.plugins.ChatGptLoginService"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
"""
if "ChatGptLoginService" not in src:
    src = re.sub(r'(\s*</application>)', '\n' + chatgpt_login_service + r'\1', src, count=1)

if "WorkshopService" not in src:
    src = src.replace('</application>', '<service android:name="com.gingery.wisteria.plugins.WorkshopService" android:exported="false" android:foregroundServiceType="dataSync" />\n</application>')

# Edge-to-edge: allow content to extend into display cutouts (notches /
# punch-holes). "shortEdges" lets the WebView render up to the cutout on
# the short edges (top/bottom), which is the standard immersive-status-bar
# mode. This attribute is a no-op on pre-API-28 devices.
if 'windowLayoutInDisplayCutoutMode' not in src:
    # The MainActivity opening tag may span multiple lines; use DOTALL so
    # [^>] also matches newlines inside the tag.
    src = re.sub(
        r'(<activity\b(?:(?!>).)*?android:name="[^"]*MainActivity[^"]*"(?:(?!>).)*?)>',
        r'\1\n            android:windowLayoutInDisplayCutoutMode="shortEdges">',
        src,
        count=1,
        flags=re.DOTALL,
    )

open(p, 'w').write(src)
PY

python3 - "$MANIFEST" << 'PY'
import sys, re
p = sys.argv[1]
src = open(p).read()
widget_block = """        <receiver
            android:name="com.gingery.wisteria.widget.ReaderWidgetProvider"
            android:exported="true"
            android:label="阅读">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/reader_widget_info" />
        </receiver>
        <receiver
            android:name="com.gingery.wisteria.widget.ReaderWidgetActionReceiver"
            android:exported="false">
            <intent-filter>
                <action android:name="com.gingery.wisteria.widget.PREV" />
                <action android:name="com.gingery.wisteria.widget.NEXT" />
                <action android:name="com.gingery.wisteria.widget.FONT_DOWN" />
                <action android:name="com.gingery.wisteria.widget.FONT_UP" />
            </intent-filter>
        </receiver>
        <service
            android:name="com.gingery.wisteria.widget.ReaderWidgetJobService"
            android:permission="android.permission.BIND_JOB_SERVICE"
            android:exported="false" />
        <activity
            android:name="com.gingery.wisteria.widget.ReaderWidgetConfigActivity"
            android:exported="true"
            android:theme="@android:style/Theme.DeviceDefault.Light">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_CONFIGURE" />
            </intent-filter>
        </activity>
"""
def drop_named(xml, tag, name):
    pattern = rf'\s*<{tag}\b[^>]*android:name="{re.escape(name)}"[^>]*/>'
    xml = re.sub(pattern, '\n', xml)
    pattern = rf'\s*<{tag}\b[^>]*android:name="{re.escape(name)}"[^>]*>[\s\S]*?</{tag}>'
    return re.sub(pattern, '\n', xml)

src = drop_named(src, 'receiver', 'com.gingery.wisteria.widget.ReaderWidgetProvider')
src = drop_named(src, 'receiver', 'com.gingery.wisteria.widget.ReaderWidgetActionReceiver')
src = drop_named(src, 'service', 'com.gingery.wisteria.widget.ReaderWidgetJobService')
src = drop_named(src, 'activity', 'com.gingery.wisteria.widget.ReaderWidgetConfigActivity')
src = re.sub(r'\s*</intent-filter>\s*</activity>\s*(?=<receiver\b[^>]*ReaderWidgetProvider|</application>)', '\n', src)
src = re.sub(r'(\s*</application>)', '\n' + widget_block + r'\1', src, count=1)
open(p, 'w').write(src)
PY

# Launcher aliases: MainActivity keeps share and deep-link filters.
# The desktop entry is exactly one of WisteriaLauncher / RippleLauncher.
python3 "$(pwd)/scripts/patch-launcher-aliases.py" "$MANIFEST"

# 3. Configure Kotlin support in app/build.gradle.
APP_GRADLE="$ANDROID_DIR/app/build.gradle"
if [ -f "$APP_GRADLE" ]; then
  python3 - "$APP_GRADLE" << 'PY'
import sys, re
p = sys.argv[1]
src = open(p).read()

if "kotlin-android" not in src:
    src = re.sub(
        r"(apply plugin: 'com\.android\.application')",
        r"\1\napply plugin: 'kotlin-android'",
        src,
        count=1,
    )

# AppAuth's library manifest requires this placeholder even though
# ChatGPT plan usage redirects to the 127.0.0.1 loopback, not a custom scheme.
if "appAuthRedirectScheme" not in src:
    src = re.sub(
        r"(defaultConfig\s*\{\s*\n)",
        r"\1        manifestPlaceholders = [appAuthRedirectScheme: 'com.gingery.wisteria']\n",
        src,
        count=1,
    )

# Kotlin stdlib + localbroadcastmanager (used by BillSnifferPlugin).
kotlin_block = """    testImplementation 'org.json:json:20240303'
    testImplementation 'junit:junit:4.13.2'
    implementation 'org.jetbrains.kotlin:kotlin-stdlib:1.9.24'
    implementation 'androidx.localbroadcastmanager:localbroadcastmanager:1.1.0'
    implementation 'androidx.documentfile:documentfile:1.1.0'
"""
if "kotlin-stdlib" not in src:
    src = re.sub(
        r"(dependencies\s*\{\s*\n)",
        r"\1" + kotlin_block,
        src,
        count=1,
    )

# In-app browser desktop client hints (UserAgentMetadata). Capacitor
# pulls webkit in as a transitive implementation dependency, which the
# app module cannot compile against. Pin the same version Capacitor 8
# uses.
if "net.openid:appauth" not in src:
    src = re.sub(
        r"(dependencies\s*\{\s*\n)",
        "\\1    implementation 'net.openid:appauth:0.11.1'\\n"
        "    implementation 'androidx.browser:browser:1.8.0'\\n"
        "    implementation 'androidx.security:security-crypto:1.1.0-alpha06'\\n"
        "    implementation 'com.nimbusds:nimbus-jose-jwt:9.40'\\n",
        src,
        count=1,
    )
src = src.replace(
    "androidx.security:security-crypto:1.0.0",
    "androidx.security:security-crypto:1.1.0-alpha06",
)

if "androidx.webkit:webkit" not in src:
    src = re.sub(
        r"(dependencies\s*\{\s*\n)",
        "\\1    implementation 'androidx.webkit:webkit:1.14.0'\n",
        src,
        count=1,
    )

open(p, 'w').write(src)
PY
fi

# 3b. Project-level build.gradle: add Kotlin gradle plugin classpath.
PROJECT_GRADLE="$ANDROID_DIR/build.gradle"
if [ -f "$PROJECT_GRADLE" ]; then
  python3 - "$PROJECT_GRADLE" << 'PY'
import sys, re
p = sys.argv[1]
src = open(p).read()
if "kotlin-gradle-plugin" not in src:
    src = re.sub(
        r"(classpath 'com\.android\.tools\.build:gradle[^']*')",
        r"\1\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.24'",
        src,
        count=1,
    )
    open(p, 'w').write(src)
PY
fi

# 4. Install the stable debug keystore so successive APK installs are
#    upgrades (data preserved) rather than fresh installs (IndexedDB
#    wipe).
KEYSTORE_SRC="$OVERLAY_DIR/wisteria-debug.keystore"
if [ -f "$KEYSTORE_SRC" ]; then
  echo "[postsync] installing stable debug keystore"
  cp "$KEYSTORE_SRC" "$ANDROID_DIR/app/wisteria-debug.keystore"

  if [ -f "$APP_GRADLE" ] && ! grep -q 'wisteria-debug.keystore' "$APP_GRADLE"; then
    python3 - "$APP_GRADLE" << 'PY'
import sys, re
p = sys.argv[1]
src = open(p).read()
patch = """
    signingConfigs {
        debug {
            storeFile file('wisteria-debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
"""
out = re.sub(r'(android\s*\{\s*\n)', r'\1' + patch, src, count=1)
open(p, 'w').write(out)
PY
  fi
fi

# 5. Sanity check — fail loud if a plugin or MainActivity didn't land.
EXPECTED=(
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/MainActivity.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/StepCounterPlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/UsageStatsPlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/SleepEstimatePlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/ShareIntentPlugin.java"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/BillSnifferPlugin.java"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/BillSnifferService.java"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/AccessibilityCapturePlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/PaymentAccessibilityService.kt"
  "$ANDROID_DIR/app/src/main/res/xml/payment_accessibility_config.xml"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/InAppBrowserPlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/InAppBrowserActivity.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/FileSaverPlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/LauncherIconPlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/ChatGptAuthPlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/ChatGptLoopbackServer.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/ChatGptCredentialStore.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/ChatGptOAuthClient.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/ChatGptResponsesClient.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/ChatGptLoginService.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/ReaderKeysPlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/plugins/ReaderWidgetPlugin.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/widget/ReaderWidgetProvider.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/widget/ReaderWidgetActionReceiver.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/widget/ReaderWidgetJobService.kt"
  "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/widget/ReaderWidgetConfigActivity.kt"
  "$ANDROID_DIR/app/src/main/res/xml/reader_widget_info.xml"
  "$ANDROID_DIR/app/src/main/res/layout/reader_widget.xml"
)
for f in "${EXPECTED[@]}"; do
  if [ ! -f "$f" ]; then
    echo "[postsync] ERROR: missing $f" >&2
    exit 1
  fi
done
for marker in 'registerPlugin(StepCounterPlugin' \
              'registerPlugin(SleepEstimatePlugin' \
              'registerPlugin(ShareIntentPlugin' \
              'registerPlugin(BillSnifferPlugin' \
              'registerPlugin(UsageStatsPlugin' \
              'registerPlugin(AccessibilityCapturePlugin' \
              'registerPlugin(InAppBrowserPlugin' \
              'registerPlugin(LauncherIconPlugin' \
              'registerPlugin(ChatGptAuthPlugin' \
              'registerPlugin(ReaderKeysPlugin' \
              'registerPlugin(ReaderWidgetPlugin'; do
  if ! grep -q "$marker" \
      "$ANDROID_DIR/app/src/main/java/com/gingery/wisteria/MainActivity.kt"; then
    echo "[postsync] ERROR: MainActivity.kt doesn't $marker" >&2
    exit 1
  fi
done

echo "[postsync] done"
