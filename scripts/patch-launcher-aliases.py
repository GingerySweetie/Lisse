#!/usr/bin/env python3
"""Give the generated Capacitor manifest two launcher aliases.

MainActivity keeps deep links, share intents, and the rest of its filters,
but loses CATEGORY_LAUNCHER so the desktop cannot show a third icon.
Wisteria starts enabled; Ripple starts disabled. PackageManager remembers
a later switch across an upgrade because the alias names stay stable.
"""
from __future__ import annotations

import re
import sys

ALIASES = """
        <activity-alias
            android:name=".WisteriaLauncher"
            android:targetActivity=".MainActivity"
            android:enabled="true"
            android:exported="true"
            android:icon="@mipmap/ic_launcher"
            android:roundIcon="@mipmap/ic_launcher_round"
            android:label="@string/app_name">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity-alias>
        <activity-alias
            android:name=".RippleLauncher"
            android:targetActivity=".MainActivity"
            android:enabled="false"
            android:exported="true"
            android:icon="@mipmap/ic_launcher_ripple"
            android:roundIcon="@mipmap/ic_launcher_ripple_round"
            android:label="@string/launcher_name_ripple">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity-alias>
"""


def _activity_span(src: str) -> tuple[int, int] | None:
    """Span of the MainActivity <activity> element, not an alias."""
    for match in re.finditer(r"<activity\b", src):
        start = match.start()
        # Opening tag.
        open_end = src.find(">", start)
        if open_end < 0:
            continue
        open_tag = src[start : open_end + 1]
        if "MainActivity" not in open_tag or "activity-alias" in open_tag:
            continue
        close = src.find("</activity>", open_end)
        if close < 0:
            return None
        return start, close + len("</activity>")
    return None


def strip_launcher_filters(activity_xml: str) -> str:
    def keep(match: re.Match[str]) -> str:
        block = match.group(0)
        if "android.intent.category.LAUNCHER" in block:
            return ""
        return block

    return re.sub(
        r"<intent-filter\b[^>]*>.*?</intent-filter>\s*",
        keep,
        activity_xml,
        flags=re.DOTALL,
    )


def patch(src: str) -> str:
    span = _activity_span(src)
    if span is None:
        raise SystemExit("MainActivity <activity> not found")
    start, end = span
    activity = strip_launcher_filters(src[start:end])
    activity = activity.replace("@style/AppTheme.NoActionBarLaunch", "@style/SkinNeutralLaunch")
    src = src[:start] + activity + src[end:]
    if "WisteriaLauncher" not in src:
        src = src.replace("</application>", ALIASES + "\n    </application>", 1)
    # The activity itself must not remain a launcher entry.
    span = _activity_span(src)
    if span is None:
        raise SystemExit("MainActivity disappeared while patching")
    activity = src[span[0] : span[1]]
    if "android.intent.category.LAUNCHER" in activity:
        raise SystemExit("MainActivity still has a LAUNCHER filter")
    if src.count("android.intent.category.LAUNCHER") != 2:
        raise SystemExit("expected exactly two LAUNCHER filters (the aliases)")
    return src


def self_test() -> None:
    sample = """<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:theme="@style/AppTheme.NoActionBarLaunch"
            android:launchMode="singleTask">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>
        </activity>
    </application>
</manifest>
"""
    out = patch(sample)
    assert "WisteriaLauncher" in out and "RippleLauncher" in out
    assert 'android:enabled="false"' in out
    assert out.count("android.intent.category.LAUNCHER") == 2
    # Idempotent.
    again = patch(out)
    assert again.count("WisteriaLauncher") == 1
    main_at = out.find('android:name=".MainActivity"')
    assert main_at > 0
    activity_close = out.find("</activity>", main_at)
    activity = out[main_at:activity_close]
    assert "@style/SkinNeutralLaunch" in activity
    assert "LAUNCHER" not in activity
    assert "android.intent.action.SEND" in activity
    print("patch-launcher-aliases self-test ok")


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] == "--self-test":
        self_test()
    elif len(sys.argv) == 2:
        path = sys.argv[1]
        src = open(path, encoding="utf-8").read()
        open(path, "w", encoding="utf-8").write(patch(src))
    else:
        raise SystemExit("usage: patch-launcher-aliases.py <AndroidManifest.xml> | --self-test")
