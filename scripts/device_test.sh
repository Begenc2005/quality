#!/usr/bin/env bash
# Runs the device tests and starts the signed release app on a connected phone or emulator.
#   scripts/device_test.sh APK_FOLDER OUTPUT_FOLDER
set -uo pipefail
apks=$1; out=$2; mkdir -p "$out"; status=0
adb shell settings put global window_animation_scale 1 >/dev/null
adb shell settings put secure immersive_mode_confirmations confirmed >/dev/null
adb shell settings put global hide_error_dialogs 1   # the emulator is slow; its own launcher complains
adb logcat -G 8M; adb logcat -c

adb install -r -t "$apks/app-debug.apk" || exit 1
adb install -r -t "$apks/app-debug-androidTest.apk" || exit 1
# The log is copied while it is written, so that something is left when the device itself stops.
adb logcat -v time > "$out/log-live.txt" 2>/dev/null & live=$!
for class in PipelineTest WindowTest; do
  echo "== $class"
  timeout 1500 adb shell am instrument -w -e class "app.safelight.$class" app.safelight.test/androidx.test.runner.AndroidJUnitRunner | tee "$out/$class.txt"
  grep -q "^OK (" "$out/$class.txt" || { status=1; echo "$class FAILED"; }
  if ! timeout 20 adb shell true; then echo "the device stopped answering during $class"; kill $live; exit 1; fi
done
kill $live
adb pull /sdcard/Android/data/app.safelight/files/screens "$out/" || true
adb logcat -d -s Safelight:V AndroidRuntime:E DEBUG:V chromium:E > "$out/log-tests.txt" || true
adb logcat -d | grep -i -E "camera|CXCP|ImageCapture|Safelight" | tail -4000 > "$out/log-camera.txt" || true
adb uninstall app.safelight.test; adb uninstall app.safelight; adb logcat -c

echo "== release app"
adb install -r "$apks/Safelight-Android.apk" || exit 1
adb shell am start -W -n app.safelight/.MainActivity
sleep 25
adb exec-out screencap -p > "$out/release-start.png"
if ! adb shell pidof app.safelight; then echo "the release app is not running"; status=1; fi
adb logcat -d -s Safelight:V AndroidRuntime:E DEBUG:V chromium:E > "$out/log-release.txt" || true
if grep -q "FATAL EXCEPTION" "$out/log-release.txt"; then echo "the release app crashed"; status=1; fi
exit $status
