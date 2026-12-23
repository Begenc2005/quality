#!/usr/bin/env bash
mkdir -p device-output
adb shell settings put global hide_error_dialogs 1
adb install -r -t apks/app-debug.apk || exit 1
adb logcat -v time > device-output/log.txt 2>/dev/null &
adb shell "run-as app.safelight mkdir -p shared_prefs"
echo "<?xml version='1.0' encoding='utf-8' standalone='yes' ?><map><string name=\"debug\">$1</string></map>" | adb shell "run-as app.safelight sh -c 'cat > shared_prefs/choices.xml'"
adb shell "run-as app.safelight cat shared_prefs/choices.xml"
adb shell am start -W -n app.safelight/.MainActivity
for i in 1 2 3 4 5 6 7 8; do sleep 6; if timeout 15 adb shell true; then echo "DIAG $1 alive after $((i*6)) s"; else echo "DIAG $1 FROZEN at $((i*6)) s"; exit 1; fi; done
timeout 30 adb exec-out screencap -p > device-output/screen.png
echo "DIAG $1 SURVIVED"
